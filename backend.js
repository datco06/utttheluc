/* Supabase browser integration. Only the publishable key belongs here. */
const SUPABASE_URL = 'https://wchefmqkljsutikeqbxw.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_XoBH9TG3xTEhkVHawRjNjQ_2yOiQ9qo';
// The event project creates its profile in the Auth signup transaction.
// A new project keeps the profile read until its trigger is verified and added here.
const PROFILE_CREATED_ON_SIGNUP_HOST = 'wchefmqkljsutikeqbxw.supabase.co';
const PROFILE_COLUMNS = 'id,email,full_name,student_code,class_name,faculty,school';
const STUDENT_VIEW_KEY = `${SESSION_KEY}:student-view-v1`;
const STUDENT_VIEW_TTL_MS = 60_000;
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
let progressVerified = false;
const pendingCompletions = new Map();
const certificateDetailsRequests = new WeakMap();
const certificateProgressRequests = new WeakMap();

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
          clearSession('sessionLoading');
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

function readStudentView(user) {
  try {
    const view = JSON.parse(sessionStorage.getItem(STUDENT_VIEW_KEY));
    if (view?.userId !== user.id || !Number.isFinite(view.savedAt)) return null;
    const age = Date.now() - view.savedAt;
    if (age < 0 || age >= STUDENT_VIEW_TTL_MS) return null;
    const { student, games } = view;
    if (typeof student?.name !== 'string' || typeof student.id !== 'string' || !Array.isArray(games)) return null;
    return { student, games: [...new Set(games.filter(index => Number.isInteger(index)
      && index >= 0 && index < gameNames.length))] };
  } catch {
    return null;
  }
}

function rememberStudentView() {
  if (!authUser || !profile || isAdmin || !progressVerified) return;
  try {
    const { name, id, school, faculty } = profile;
    sessionStorage.setItem(STUDENT_VIEW_KEY, JSON.stringify({
      userId: authUser.id, savedAt: Date.now(), student: { name, id, school, faculty }, games: completed
    }));
  } catch { /* Storage can be unavailable in private browser contexts. */ }
}

function forgetStudentView() {
  try { sessionStorage.removeItem(STUDENT_VIEW_KEY); } catch { /* Storage is optional. */ }
}

function showStudentView(student, games, verified) {
  isAdmin = false;
  profile = student;
  completed = games;
  progressVerified = verified;
  setAuthNav();
  rememberStudentView();
  show('user');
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

  if (screen !== 'certificate') resetCertificateExport();
  document.querySelectorAll('.screen').forEach(section => {
    section.classList.toggle('active', section.id === screen);
  });
  delete document.documentElement.dataset.initialScreen;
  if (screen === 'sessionLoading') return;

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

function clearSession(screen = 'register') {
  closeModal();
  authUser = null;
  isAdmin = false;
  profile = null;
  completed = [];
  progressVerified = false;
  forgetStudentView();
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
  show(screen);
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

function loadCertificateDetails(student) {
  if (student.school !== undefined && student.faculty !== undefined) return Promise.resolve();
  const user = authUser;
  if (!user || profile !== student) return Promise.resolve();

  if (!certificateDetailsRequests.has(student)) {
    // Older session snapshots may omit these details. Read both together once.
    const request = (async () => {
      const { data, error } = await db.from('profiles').select('school,faculty').eq('id', user.id).maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('Không tìm thấy hồ sơ sinh viên.');
      if (authUser !== user || profile !== student) return;
      student.school = data.school ?? null;
      student.faculty = data.faculty ?? null;
      rememberStudentView();
    })().finally(() => certificateDetailsRequests.delete(student));
    certificateDetailsRequests.set(student, request);
  }
  return certificateDetailsRequests.get(student);
}

function profileFromSignup(user, submittedFields) {
  if (new URL(SUPABASE_URL).hostname !== PROFILE_CREATED_ON_SIGNUP_HOST) return null;
  const metadata = user.user_metadata;
  if (!user.email || !metadata) return null;
  for (const [key, value] of Object.entries(submittedFields)) {
    if (metadata[key] !== value) return null;
  }
  return mapProfile({ ...submittedFields, email: user.email });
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

function verifyCertificateProgress(student) {
  const user = authUser;
  if (!user || profile !== student) return Promise.resolve(false);
  if (progressVerified) return Promise.resolve(completed.length >= 5);

  if (!certificateProgressRequests.has(student)) {
    const request = (async () => {
      const snapshot = await fetchSessionSnapshot(user.id);
      if (authUser !== user || profile !== student) return false;
      if (!snapshot?.profile || snapshot.is_admin === true) return false;
      Object.assign(student, mapProfile(snapshot.profile));
      // A scan may have returned a newer progress snapshot while this read was pending.
      if (!progressVerified) completed = gameIndexes(snapshot.game_ids || []);
      progressVerified = true;
      rememberStudentView();
      renderGames();
      return completed.length >= 5;
    })().finally(() => certificateProgressRequests.delete(student));
    certificateProgressRequests.set(student, request);
  }
  return certificateProgressRequests.get(student);
}

async function enterSession(user) {
  authUser = user;
  progressVerified = false;
  const snapshot = await fetchSessionSnapshot(user.id);
  if (authUser !== user) return;
  isAdmin = snapshot?.is_admin === true;

  if (isAdmin) {
    forgetStudentView();
    setAuthNav();
    show('admin');
    return;
  }
  if (isAdminRoute()) {
    setAuthNav();
    show('login');
    toast('Tài khoản này chưa được cấp quyền quản trị.');
    return;
  }
  if (!snapshot?.profile) throw new Error('Tài khoản chưa có hồ sơ sinh viên.');
  showStudentView(mapProfile(snapshot.profile), gameIndexes(snapshot.game_ids || []), true);
}

async function restoreSession() {
  const guestScreen = isAdminRoute() ? 'login' : 'register';
  if (!hasSessionToRestore()) {
    forgetStudentView();
    show(guestScreen);
    return;
  }
  show('sessionLoading');
  try {
    const client = await getClient();
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    const user = data.session?.user;
    if (!user) {
      forgetStudentView();
      show(guestScreen);
      return;
    }
    const view = guestScreen === 'register' ? readStudentView(user) : null;
    if (view) {
      authUser = user;
      showStudentView(view.student, view.games, false);
      return;
    }
    await enterSession(user);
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
    const label = submit.textContent;
    submit.disabled = true;
    submit.textContent = formId === 'regForm' ? 'Đang đăng ký…' : 'Đang đăng nhập…';
    try {
      await startup;
      await action(await getClient());
    } catch (error) {
      if (error.name === 'AbortError') return;
      toast(error.status === 429
        ? 'Hệ thống đang nhận nhiều yêu cầu. Vui lòng đợi một chút rồi thử lại.'
        : error.message || 'Không kết nối được với Supabase. Hãy thử lại.');
    } finally {
      submit.textContent = label;
      submit.disabled = false;
      authPending = false;
    }
  });
}

function waitForEnrollmentTimer(ms, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function reserveEnrollmentTicket(id, signal) {
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  const timer = setTimeout(() => controller.abort(), 8_000);
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    const response = await fetch('/api/enrollment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
      signal: controller.signal
    });
    if (!response.ok) throw new Error('Chưa giữ được lượt đăng ký. Vui lòng thử lại sau ít giây.');
    return await response.json();
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error('Chưa giữ được lượt đăng ký. Vui lòng thử lại sau ít giây.');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

async function waitForEnrollmentSlot() {
  if (location.protocol === 'file:') return;

  const wait = document.getElementById('enrollmentWait');
  const countdown = document.getElementById('enrollmentCountdown');
  const cancel = document.getElementById('cancelEnrollmentWait');
  const controller = new AbortController();
  const { signal } = controller;
  const cancelWait = () => controller.abort();
  cancel.addEventListener('click', cancelWait);

  try {
    const id = crypto.randomUUID();
    for (let attempt = 0; attempt < 3; attempt++) {
      const sentAt = performance.now();
      const ticket = await reserveEnrollmentTicket(id, signal);
      if (ticket.mode === 'disabled') return;
      if (ticket.mode !== 'scheduled' || !Number.isFinite(ticket.waitMs)
        || !Number.isFinite(ticket.expiresInMs) || ticket.waitMs < 0) {
        throw new Error('Chưa giữ được lượt đăng ký. Vui lòng thử lại.');
      }

      const readyAt = performance.now() + ticket.waitMs;
      const expiresAt = sentAt + ticket.expiresInMs;
      if (readyAt > expiresAt) {
        await waitForEnrollmentTimer(Math.max(1, expiresAt - performance.now() + 1), signal);
        continue;
      }

      while (performance.now() < readyAt) {
        if (performance.now() >= expiresAt) break;
        const remaining = readyAt - performance.now();
        wait.hidden = false;
        countdown.textContent = `${Math.ceil(remaining / 1_000)} giây`;
        await waitForEnrollmentTimer(Math.min(remaining, 1_000), signal);
      }
      signal.throwIfAborted();
      if (performance.now() < expiresAt) return;
    }
    throw new Error('Lượt đăng ký đã hết hạn. Bạn có thể bấm Đăng ký lại.');
  } finally {
    wait.hidden = true;
    cancel.removeEventListener('click', cancelWait);
  }
}

bindAuthForm('regForm', async client => {
  const field = id => document.getElementById(id).value.trim();
  const submittedFields = {
    full_name: field('name'),
    student_code: field('studentId'),
    class_name: field('className'),
    faculty: field('faculty'),
    school: canonicalSchoolName(field('school'))
  };
  if (Object.values(submittedFields).some(value => !value)) {
    throw new Error('Vui lòng điền đầy đủ thông tin sinh viên.');
  }

  const credentials = {
    email: field('email'),
    password: document.getElementById('password').value,
    options: { data: submittedFields }
  };
  await waitForEnrollmentSlot();
  const { data, error } = await client.auth.signUp(credentials);
  if (error) throw error;
  if (!data.session) {
    show('login');
    toast('Đã tạo tài khoản. Hãy mở Gmail xác nhận rồi đăng nhập để tiếp tục.');
    return;
  }

  const user = data.session.user;
  authUser = user;
  let student = profileFromSignup(user, submittedFields);
  if (!student) {
    const row = await fetchProfile(user.id);
    if (authUser !== user) return;
    if (!row) throw new Error('Tài khoản chưa có hồ sơ sinh viên.');
    student = mapProfile(row);
  }
  showStudentView(student, [], true);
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
    const message = 'Mã QR không khớp với trò chơi này. Hãy quét lại đúng mã tại trạm.';
    if (status.textContent !== message) status.textContent = message;
    return;
  }
  scan.checking = true;
  const alreadyQualified = completed.length >= 5;
  try {
    if (!progressVerified || !completed.includes(scan.index)) {
      status.textContent = 'Đang ghi nhận kết quả…';
      const confirmed = gameIndexes(await recordGame(scan, value));
      if (authUser !== scan.user) return;
      if (!confirmed.includes(scan.index)) throw new Error('Chưa ghi nhận được lượt quét. Hãy thử lại.');
      // Concurrent responses must not undo completions already confirmed for this session.
      completed = progressVerified ? [...new Set([...completed, ...confirmed])] : confirmed;
      progressVerified = true;
      rememberStudentView();
      renderGames();
    }
    if (activeScan !== scan) return;
    closeModal();
    toast('Bạn đã hoàn thành trò chơi!');
    if (!alreadyQualified && completed.length >= 5) {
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

const startup = restoreSession();
