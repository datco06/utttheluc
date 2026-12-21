begin;

-- These functions run with the caller's grants and row level security policies.
-- They combine existing application operations without changing Auth or QR validation.
create or replace function public.event_session_snapshot()
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_profile jsonb;
  v_games jsonb;
begin
  if v_user is null then
    raise exception 'Yêu cầu đăng nhập.' using errcode = '42501';
  end if;

  if public.is_admin() then
    return jsonb_build_object('is_admin', true);
  end if;

  select jsonb_build_object('full_name', p.full_name, 'student_code', p.student_code)
    into v_profile
    from public.profiles as p
    where p.id = v_user;

  select coalesce(jsonb_agg(distinct c.game_id), '[]'::jsonb)
    into v_games
    from public.game_completions as c
    where c.user_id = v_user and c.game_id between 1 and 10;

  return jsonb_build_object('is_admin', false, 'profile', v_profile, 'game_ids', v_games);
end;
$$;

create or replace function public.event_complete_game(p_qr_code text)
returns jsonb
language plpgsql
volatile
security invoker
-- Keep the standard schemas visible to the existing QR validator.
set search_path = pg_catalog, public, extensions, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_games jsonb;
begin
  if v_user is null then
    raise exception 'Yêu cầu đăng nhập.' using errcode = '42501';
  end if;

  perform public.complete_game(p_qr_code);
  select coalesce(jsonb_agg(distinct c.game_id), '[]'::jsonb)
    into v_games
    from public.game_completions as c
    where c.user_id = v_user and c.game_id between 1 and 10;

  return v_games;
end;
$$;

create or replace function public.event_admin_page(p_after uuid default null)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if auth.uid() is null or public.is_admin() is distinct from true then
    raise exception 'Yêu cầu quyền quản trị.' using errcode = '42501';
  end if;

  return (
    with profile_page as materialized (
      select p.id, p.email, p.full_name, p.student_code, p.class_name,
             p.faculty, p.school, p.created_at
      from public.profiles as p
      where (p_after is null or p.id > p_after)
        and not exists (
          select 1 from public.user_roles as r where r.user_id = p.id and r.role = 'admin'
        )
      order by p.id
      limit 500
    )
    select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('done', progress.done) order by p.id), '[]'::jsonb)
    from profile_page as p
    cross join lateral (
      select count(distinct c.game_id) as done
      from public.game_completions as c
      where c.user_id = p.id and c.game_id between 1 and 10
    ) as progress
  );
end;
$$;

revoke execute on function public.event_session_snapshot() from public, anon;
revoke execute on function public.event_complete_game(text) from public, anon;
revoke execute on function public.event_admin_page(uuid) from public, anon;
grant execute on function public.event_session_snapshot() to authenticated;
grant execute on function public.event_complete_game(text) to authenticated;
grant execute on function public.event_admin_page(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
