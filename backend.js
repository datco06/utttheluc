/* Supabase browser integration. Only the publishable key belongs here. */
const SUPABASE_URL = 'https://wchefmqkljsutikeqbxw.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_XoBH9TG3xTEhkVHawRjNjQ_2yOiQ9qo';
// Keep the existing key so sessions created before this update are still restored.
const SESSION_KEY = 'sb-wchefmqkljsutikeqbxw-auth-token';
const PROFILE_COLUMNS = 'id,email,full_name,student_code,class_name,faculty,school';
const fixedQrCodes = gameNames.map((_, index) => `UTT-GAME-${String(index + 1).padStart(2, '0')}-2026`);
const unavailableRpc = new Set();
const localRenderAdmin = renderAdmin;

let db;
let clientPromise;
let authUser = null;
let isAdmin = false;
let authPending = false;
let adminRowsLoaded = false;
let adminLoad = null;
let activeScan = null;
let cameraCleanup = Promise.resolve();
const pendingCompletions = new Map();

function getClient() {
  if (!clientPromise) {
    clientPromise = (async () => {
      if (!window.supabase) await loadExternalScript('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2');
      db = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        auth: { storageKey: SESSION_KEY }
      });
      db.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' && authUser) clearSession();
        if (event === 'SIGNED_IN' && !authPending && authUser && session?.user.id !== authUser.id) {
          clearSession();
          // Supabase holds the Auth lock during this callback.
          setTimeout(() => { void restoreSession(); }, 0);
        }
      });
      return db;
    })().catch(error => {
      clientPromise = null;
      throw error;
    });
  }
  return clientPromise;
}

function hasSessionToRestore() {
  const page = new URL(location.href);
  const hash = new URLSearchParams(page.hash.slice(1));
  if (page.searchParams.has('code') || hash.has('access_token') || hash.has('error')) return true;
  try {
    return localStorage.getItem(SESSION_KEY) !== null;
  } catch {
    // Let Supabase detect any alternate session storage when localStorage is blocked.
    return true;
  }
}

function mapProfile(row) {
  return {
    name: row.full_name,
    email: row.email,
    id: row.student_code,
    className: row.class_name,
    faculty: row.faculty,
    school: row.school
  };
}

function gameIndexes(ids) {
  return [...new Set(ids.map(id => Number(id) - 1))]
    .filter(index => Number.isInteger(index) && index >= 0 && index < gameNames.length);
}

function isAdminRoute() {
  return location.pathname.replace(/\/$/, '').endsWith('/admin')
    || new URLSearchParams(location.search).has('admin');
}

function setAuthNav() {
  document.getElementById('topNav').innerHTML = authUser
    ? '<button type="button" onclick="signOut()">Đăng xuất</button>'
    : '';
}

function show(screen) {
  if ((screen === 'admin' || screen === 'qrs') && (!authUser || !isAdmin)) {
    toast('Trang này dành cho quản trị viên. Hãy đăng nhập bằng tài khoản admin.');
    screen = 'login';
  }

  document.querySelectorAll('.screen').forEach(section => {
    section.classList.toggle('active', section.id === screen);
  });

  if (screen === 'admin' || screen === 'qrs') {
    history.replaceState({}, '', adminPath());
  } else if (screen !== 'login' && isAdminRoute()) {
    const url = new URL(publicPath(), location.origin);
    url.search = location.search;
    url.searchParams.delete('admin');
    history.replaceState({}, '', url.pathname + url.search);
  }

  if (screen === 'admin') renderAdmin();
  if (screen === 'user') renderGames();
}

function clearSession() {
  closeModal();
  authUser = null;
  isAdmin = false;
  profile = null;
  completed = [];
  students = [];
  adminRowsLoaded = false;
  adminLoad = null;
  adminPage = 0;
  document.getElementById('studentRows').replaceChildren();
  ['totalStat', 'qualifiedStat', 'pendingStat'].forEach(id => {
    document.getElementById(id).textContent = '0';
  });
  document.getElementById('adminPages').hidden = true;
  document.getElementById('exportStudentsButton').disabled = true;
  setAuthNav();
  show('register');
}

async function signOut() {
  try {
    const { error } = await db.auth.signOut();
    if (error) throw error;
    if (authUser) clearSession();
    toast('Đã đăng xuất.');
  } catch (error) {
    toast(error.message || 'Chưa đăng xuất được. Hãy thử lại.');
  }
}

async function optionalRpc(name, args) {
  if (unavailableRpc.has(name)) return undefined;
  const { data, error } = await db.rpc(name, args);
  // A site deploy can occur before the database migration. Only fall back for a missing RPC.
  if (error?.code === 'PGRST202') {
    unavailableRpc.add(name);
    return undefined;
  }
  if (error) throw error;
  return data;
}

async function fetchProfile(userId) {
  const { data, error } = await db.from('profiles').select(PROFILE_COLUMNS).eq('id', userId).maybeSingle();
  if (error) throw error;
  return data;
}

async function fetchProgress(userId) {
  const { data, error } = await db.from('game_completions').select('game_id').eq('user_id', userId);
  if (error) throw error;
  return (data || []).map(row => row.game_id);
}

async function fetchSessionSnapshot(userId) {
  const snapshot = await optionalRpc('event_session_snapshot');
  if (snapshot !== undefined) return snapshot;

  const { data: admin, error } = await db.rpc('is_admin');
  if (error) throw error;
  if (admin || isAdminRoute()) return { is_admin: Boolean(admin) };
  const [row, ids] = await Promise.all([fetchProfile(userId), fetchProgress(userId)]);
  return { is_admin: false, profile: row, game_ids: ids };
}

async function enterSession(user) {
  authUser = user;
  const snapshot = await fetchSessionSnapshot(user.id);
  if (authUser !== user) return;
  isAdmin = snapshot?.is_admin === true;
  setAuthNav();

  if (isAdmin) {
    show('admin');
    return;
  }
  if (isAdminRoute()) {
    show('login');
    toast('Tài khoản này chưa được cấp quyền quản trị.');
    return;
  }
  if (!snapshot?.profile) throw new Error('Tài khoản chưa có hồ sơ sinh viên.');
  profile = mapProfile(snapshot.profile);
  completed = gameIndexes(snapshot.game_ids || []);
  show('user');
}

async function restoreSession() {
  if (!hasSessionToRestore()) return;
  try {
    const client = await getClient();
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    if (data.session?.user) await enterSession(data.session.user);
  } catch (error) {
    setAuthNav();
    show('login');
    toast(error.message || 'Không tải được tài khoản.');
  }
}

function bindAuthForm(formId, action) {
  const form = document.getElementById(formId);
  form.addEventListener('focusin', () => { void getClient().catch(() => {}); }, { once: true });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (authPending) return;
    authPending = true;
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      await startup;
      await action(await getClient());
    } catch (error) {
      toast(error.message || 'Không kết nối được với Supabase. Hãy thử lại.');
    } finally {
      submit.disabled = false;
      authPending = false;
    }
  });
}

bindAuthForm('regForm', async client => {
  const field = id => document.getElementById(id).value.trim();
  const { data, error } = await client.auth.signUp({
    email: field('email'),
    password: document.getElementById('password').value,
    options: { data: {
      full_name: field('name'), student_code: field('studentId'),
      class_name: field('className'), faculty: field('faculty'),
      school: canonicalSchoolName(field('school'))
    } }
  });
  if (error) throw error;
  if (!data.session) {
    show('login');
    toast('Đã tạo tài khoản. Hãy mở Gmail xác nhận rồi đăng nhập để tiếp tục.');
    return;
  }

  const user = data.session.user;
  authUser = user;
  const row = await fetchProfile(user.id);
  if (authUser !== user) return;
  if (!row) throw new Error('Tài khoản chưa có hồ sơ sinh viên.');
  isAdmin = false;
  profile = mapProfile(row);
  completed = [];
  setAuthNav();
  show('user');
});

bindAuthForm('loginForm', async client => {
  const email = document.getElementById('loginEmail').value.trim().toLowerCase();
  const password = document.getElementById('loginPassword').value;
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) {
    if (/invalid login credentials/i.test(error.message)) {
      throw new Error('Email hoặc mật khẩu không đúng, hoặc tài khoản chưa được xác nhận.');
    }
    if (/email not confirmed/i.test(error.message)) {
      throw new Error('Hãy xác nhận email trước khi đăng nhập.');
    }
    throw error;
  }
  await enterSession(data.user);
});

async function ensureAdminQrCode(index) {
  if (!isAdmin) throw new Error('Tài khoản này chưa được cấp quyền quản trị.');
  if (!window.QRCode) await loadExternalScript('https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js');
  if (!isAdmin) return null;
  const target = document.getElementById(`qr-${index}`);
  if (!target.querySelector('canvas, img')) {
    new QRCode(target, {
      text: fixedQrCodes[index], width: 440, height: 440,
      correctLevel: QRCode.CorrectLevel.M
    });
  }
  return target.querySelector('canvas');
}

async function fetchLegacyAdminRows() {
  const pageSize = 1000;
  const profiles = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await db.from('profiles').select(PROFILE_COLUMNS)
      .order('created_at', { ascending: false }).order('id').range(from, from + pageSize - 1);
    if (error) throw error;
    profiles.push(...data);
    if (data.length < pageSize) break;
  }
  const { data: roles, error } = await db.from('user_roles').select('user_id').eq('role', 'admin');
  if (error) throw error;
  const adminIds = new Set(roles.map(row => row.user_id));
  const progress = new Map();
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await db.from('game_completions').select('user_id,game_id')
      .order('user_id').order('game_id').range(from, from + pageSize - 1);
    if (error) throw error;
    for (const item of data) {
      if (!progress.has(item.user_id)) progress.set(item.user_id, new Set());
      progress.get(item.user_id).add(item.game_id);
    }
    if (data.length < pageSize) break;
  }
  return profiles.filter(row => !adminIds.has(row.id))
    .map(row => ({ ...mapProfile(row), done: progress.get(row.id)?.size || 0 }));
}

async function fetchAdminRows() {
  const pageSize = 500;
  let after = null;
  const rows = [];
  for (;;) {
    const page = await optionalRpc('event_admin_page', { p_after: after });
    if (page === undefined) return fetchLegacyAdminRows();
    rows.push(...page);
    if (page.length < pageSize) break;
    after = page[page.length - 1].id;
  }
  rows.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
  return rows.map(row => ({ ...mapProfile(row), done: row.done }));
}

function loadAdminRows() {
  if (adminLoad) return;
  const user = authUser;
  const tbody = document.getElementById('studentRows');
  const exportButton = document.getElementById('exportStudentsButton');
  document.getElementById('adminPages').hidden = true;
  exportButton.disabled = true;
  tbody.innerHTML = '<tr><td colspan="6" class="empty">Đang tải danh sách…</td></tr>';

  const request = fetchAdminRows().then(rows => {
    if (authUser !== user || !isAdmin) return;
    students = rows.map(student => ({
      ...student,
      searchText: [student.name, student.id, student.className, student.faculty, student.email]
        .join(' ').toLocaleLowerCase('vi')
    }));
    adminRowsLoaded = true;
    exportButton.disabled = false;
    localRenderAdmin();
  }).catch(error => {
    if (authUser !== user || !isAdmin) return;
    tbody.innerHTML = '<tr><td colspan="6" class="empty">Không tải được danh sách. Hãy kiểm tra quyền admin và kết nối Supabase.</td></tr>';
    toast(error.message || 'Không tải được danh sách.');
  }).finally(() => {
    if (adminLoad === request) adminLoad = null;
  });
  adminLoad = request;
}

renderAdmin = function () {
  if (!isAdmin) return;
  if (adminRowsLoaded) localRenderAdmin();
  else loadAdminRows();
};

function openGame(index) {
  if (!authUser || !profile) return;
  closeModal();
  const scan = { index, user: authUser, reader: null, starting: null, checking: false };
  activeScan = scan;
  document.getElementById('modalTitle').textContent = gameNames[index];
  document.getElementById('scanStatus').textContent = 'Đang mở camera…';
  document.getElementById('qrModal').classList.add('open');
  void startScanner(scan);
}

async function startScanner(scan) {
  const status = document.getElementById('scanStatus');
  try {
    if (!window.Html5Qrcode) await loadExternalScript('https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js');
    await cameraCleanup;
    if (activeScan !== scan) return;
    scan.reader = new Html5Qrcode('scannerReader');
    scan.starting = scan.reader.start(
      { facingMode: 'environment' }, { fps: 10, qrbox: { width: 240, height: 240 } },
      value => { if (activeScan === scan && !scan.checking) void completeCurrent(scan, value); },
      () => {}
    );
    await scan.starting;
    if (activeScan === scan && !scan.checking) status.textContent = 'Đưa mã QR vào khung hình để quét.';
  } catch {
    if (activeScan === scan) {
      status.textContent = 'Không mở được camera. Hãy cấp quyền camera và mở trang bằng HTTPS.';
    }
  }
}

function closeModal() {
  const scan = activeScan;
  activeScan = null;
  document.getElementById('qrModal').classList.remove('open');
  document.getElementById('retryScan').hidden = true;
  if (scan?.reader) {
    cameraCleanup = cameraCleanup.then(async () => {
      try { await scan.starting; } catch { /* A rejected start has no running stream. */ }
      try {
        if (scan.reader.isScanning) await scan.reader.stop();
        scan.reader.clear();
      } catch { /* The camera element may already be clear. */ }
    });
  }
}

function retryScan() {
  if (!activeScan) return;
  document.getElementById('retryScan').hidden = true;
  document.getElementById('scanStatus').textContent = 'Đưa mã QR vào khung hình để quét lại.';
  activeScan.checking = false;
}

function recordGame(scan, value) {
  const key = `${scan.user.id}:${scan.index}`;
  if (pendingCompletions.has(key)) return pendingCompletions.get(key);
  const request = (async () => {
    const ids = await optionalRpc('event_complete_game', { p_qr_code: value });
    if (ids !== undefined) return ids;

    const { error } = await db.rpc('complete_game', { p_qr_code: value });
    if (error) throw error;
    return fetchProgress(scan.user.id);
  })().finally(() => pendingCompletions.delete(key));
  pendingCompletions.set(key, request);
  return request;
}

async function completeCurrent(scan, scannedValue) {
  const status = document.getElementById('scanStatus');
  const value = String(scannedValue || '').trim().toUpperCase();
  if (value !== fixedQrCodes[scan.index]) {
    status.textContent = 'Mã QR không khớp với trò chơi này. Hãy quét lại đúng mã tại trạm.';
    return;
  }
  scan.checking = true;
  try {
    if (!completed.includes(scan.index)) {
      status.textContent = 'Đang ghi nhận kết quả…';
      const confirmed = gameIndexes(await recordGame(scan, value));
      if (authUser !== scan.user) return;
      if (!confirmed.includes(scan.index)) throw new Error('Chưa ghi nhận được lượt quét. Hãy thử lại.');
      // Concurrent responses must not undo completions already confirmed for this session.
      completed = [...new Set([...completed, ...confirmed])];
      renderGames();
    }
    if (activeScan !== scan) return;
    closeModal();
    toast('Bạn đã hoàn thành trò chơi!');
    if (completed.length >= 5) {
      setTimeout(() => {
        if (authUser === scan.user && !activeScan && document.getElementById('user').classList.contains('active')) {
          openCertificate();
        }
      }, 650);
    }
  } catch (error) {
    if (activeScan !== scan) return;
    status.textContent = error.message || 'Chưa ghi nhận được. Vui lòng thử lại.';
    document.getElementById('retryScan').hidden = false;
  }
}

show(isAdminRoute() ? 'login' : 'register');
const startup = restoreSession();
