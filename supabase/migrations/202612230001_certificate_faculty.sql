begin;

-- Include the saved school and faculty in the same session request.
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

  select jsonb_build_object(
           'full_name', p.full_name,
           'student_code', p.student_code,
           'school', p.school,
           'faculty', p.faculty
         )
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

revoke execute on function public.event_session_snapshot() from public, anon;
grant execute on function public.event_session_snapshot() to authenticated;

notify pgrst, 'reload schema';
commit;
