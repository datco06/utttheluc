/* Supabase browser integration. Only the publishable key belongs here; never add a secret key. */
const SUPABASE_URL = 'https://wchefmqkljsutikeqbxw.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_XoBH9TG3xTEhkVHawRjNjQ_2yOiQ9qo';
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
const fixedQrCodes = gameNames.map((_, i) => `UTT-GAME-${String(i + 1).padStart(2, '0')}-2026`);
let authUser = null;
let isAdmin = false;
let adminRowsLoaded = false;
let adminQrCodesPromise = null;
const localRenderAdmin = renderAdmin;

function mapProfile(row) {
  return { name: row.full_name, email: row.email, id: row.student_code, className: row.class_name, faculty: row.faculty, school: row.school };
}
function isAdminRoute() { return location.pathname.replace(/\/$/, '').endsWith('/admin') || new URLSearchParams(location.search).has('admin'); }
async function ensureAdminQrCodes() {
  if (!adminQrCodesPromise) {
    adminQrCodesPromise = (async () => {
      if (!window.QRCode) await loadExternalScript('https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js');
      document.querySelectorAll('#qrCards .qr-source').forEach((target, i) => {
        if (!target.querySelector('canvas, img')) new QRCode(target, { text: fixedQrCodes[i], width: 440, height: 440, correctLevel: QRCode.CorrectLevel.M });
      });
    })();
    adminQrCodesPromise.catch(() => { adminQrCodesPromise = null; });
  }
  return adminQrCodesPromise;
}
function persist() { /* Auth and event progress are stored in Supabase, never in localStorage. */ }
function setAuthNav() {
  const nav = document.getElementById('topNav');
  nav.innerHTML = authUser ? '<button type="button" onclick="signOut()">Đăng xuất</button>' : '';
}
async function loadProfileAndProgress() {
  if (!authUser) { profile = null; completed = []; return false; }
  const { data: row, error } = await db.from('profiles').select('id,email,full_name,student_code,class_name,faculty,school').eq('id', authUser.id).maybeSingle();
  if (error) throw error;
  if (!row) throw new Error('Tài khoản chưa có hồ sơ sinh viên.');
  profile = mapProfile(row);
  const { data: rows, error: progressError } = await db.from('game_completions').select('game_id').eq('user_id', authUser.id);
  if (progressError) throw progressError;
  completed = [...new Set((rows || []).map(item => Number(item.game_id) - 1))].filter(i => i >= 0 && i < 10);
  return true;
}
function show(id) {
  if (id === 'admin' || id === 'qrs') {
    if (!authUser || !isAdmin) { toast('Trang này dành cho quản trị viên. Hãy đăng nhập bằng tài khoản admin.'); id = 'login'; }
  }
  if (id === 'qrs') void ensureAdminQrCodes().catch(() => toast('Không tải được thư viện tạo mã QR.'));
  document.querySelectorAll('.screen').forEach(screen => screen.classList.remove('active'));
  document.getElementById(id).classList.add('active');
  if (id === 'admin' || id === 'qrs') history.replaceState({}, '', adminPath());
  else if (location.pathname.endsWith('/admin')) history.replaceState({}, '', publicPath());
  if (id === 'admin') { if (adminRowsLoaded) localRenderAdmin(); else void loadAdminRows(); }
  if (id === 'user') renderGames();
}
async function signOut() {
  await db.auth.signOut();
  authUser = null; isAdmin = false; profile = null; completed = []; students = []; adminRowsLoaded = false;
  setAuthNav(); show('register'); toast('Đã đăng xuất.');
}
async function loadAdminRows() {
  const tbody = document.getElementById('studentRows');
  tbody.innerHTML = '<tr><td colspan="6" class="empty">Đang tải danh sách…</td></tr>';
  try {
    const pageSize = 1000;
    let profiles = [];
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await db.from('profiles').select('id,email,full_name,student_code,class_name,faculty,school').order('created_at', { ascending: false }).range(from, from + pageSize - 1);
      if (error) throw error;
      profiles.push(...(data || []));
      if (!data || data.length < pageSize) break;
    }
    const { data: roleRows, error: roleError } = await db.from('user_roles').select('user_id');
    if (roleError) throw roleError;
    const adminIds = new Set((roleRows || []).map(row => row.user_id));
    let completions = [];
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await db.from('game_completions').select('user_id,game_id').range(from, from + pageSize - 1);
      if (error) throw error;
      completions.push(...(data || []));
      if (!data || data.length < pageSize) break;
    }
    const progress = new Map();
    completions.forEach(item => progress.set(item.user_id, (progress.get(item.user_id) || 0) + 1));
    students = profiles.filter(row => !adminIds.has(row.id)).map(row => ({ ...mapProfile(row), userId: row.id, done: progress.get(row.id) || 0 }));
    adminRowsLoaded = true;
    localRenderAdmin();
  } catch (error) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty">Không tải được danh sách. Hãy kiểm tra quyền admin và kết nối Supabase.</td></tr>';
    toast(error.message || 'Không tải được danh sách.');
  }
}
renderAdmin = function () {
  if (!isAdmin) return;
  if (adminRowsLoaded) localRenderAdmin();
  else void loadAdminRows();
};
async function completeCurrent(scannedValue) {
  const value = String(scannedValue || '').trim().toUpperCase();
  if (value !== fixedQrCodes[currentGame]) {
    document.getElementById('scanStatus').textContent = 'Mã QR không khớp với trò chơi này. Hãy quét lại đúng mã tại trạm.';
    scannerBusy = true; return;
  }
  scannerBusy = false;
  document.getElementById('scanStatus').textContent = 'Đang ghi nhận kết quả…';
  const { error } = await db.rpc('complete_game', { p_qr_code: value });
  if (error) {
    document.getElementById('scanStatus').textContent = error.message || 'Chưa ghi nhận được. Vui lòng thử lại.';
    return;
  }
  await stopScanner();
  await loadProfileAndProgress();
  closeModal(); renderGames(); toast('Bạn đã hoàn thành trò chơi!');
  if (completed.length >= 5) setTimeout(openCertificate, 650);
}

document.getElementById('regForm').addEventListener('submit', async event => {
  event.preventDefault(); event.stopImmediatePropagation();
  const p = { name: document.getElementById('name').value.trim(), email: document.getElementById('email').value.trim(), id: document.getElementById('studentId').value.trim(), className: document.getElementById('className').value.trim(), faculty: document.getElementById('faculty').value.trim(), school: document.getElementById('school').value.trim() };
  const password = document.getElementById('password').value;
  const { data, error } = await db.auth.signUp({ email: p.email, password, options: { data: { full_name: p.name, student_code: p.id, class_name: p.className, faculty: p.faculty, school: p.school } } });
  if (error) { toast(error.message); return; }
  authUser = data.user;
  if (!data.session) {
    toast('Đã tạo tài khoản. Hãy mở Gmail xác nhận rồi đăng nhập để tiếp tục.');
    show('login'); return;
  }
  try { await loadProfileAndProgress(); setAuthNav(); show('user'); }
  catch (err) { toast(err.message || 'Đã tạo tài khoản nhưng chưa tải được hồ sơ.'); }
}, true);
document.getElementById('loginForm').addEventListener('submit', async event => {
  event.preventDefault(); event.stopImmediatePropagation();
  const email = document.getElementById('loginEmail').value.trim().toLowerCase();
  const password = document.getElementById('loginPassword').value;
  const { data, error } = await db.auth.signInWithPassword({ email, password });
  if (error) {
    const message = error.message || '';
    if (/invalid login credentials/i.test(message)) toast('Email hoặc mật khẩu không đúng, hoặc tài khoản chưa được xác nhận.');
    else if (/email not confirmed/i.test(message)) toast('Hãy xác nhận email trước khi đăng nhập.');
    else toast(`Đăng nhập chưa được: ${message || 'không kết nối được Supabase.'}`);
    return;
  }
  authUser = data.user;
  try {
    const { data: adminFlag, error: roleError } = await db.rpc('is_admin');
    if (roleError) throw roleError;
    isAdmin = !!adminFlag; setAuthNav();
    if (isAdmin) { show('admin'); return; }
    await loadProfileAndProgress();
    if (isAdminRoute()) toast('Tài khoản này chưa được cấp quyền quản trị.');
    else show('user');
  } catch (err) { toast(err.message || 'Không thể tải tài khoản.'); }
}, true);

async function initializeSupabaseApp() {
  const { data, error } = await db.auth.getSession();
  if (error) { toast('Không kết nối được với Supabase.'); return; }
  authUser = data.session?.user || null;
  if (authUser) {
    try {
      const { data: adminFlag } = await db.rpc('is_admin'); isAdmin = !!adminFlag;
      setAuthNav();
      if (isAdmin) show('admin');
      else {
        await loadProfileAndProgress();
        if (isAdminRoute()) show('login');
        else show('user');
      }
    } catch (error) { toast(error.message || 'Không tải được tài khoản.'); show('login'); }
  } else {
    setAuthNav(); show(location.pathname.replace(/\/$/, '').endsWith('/admin') ? 'login' : 'register');
  }
  db.auth.onAuthStateChange((_event, session) => {
    authUser = session?.user || null;
    if (!authUser) { isAdmin = false; profile = null; completed = []; setAuthNav(); }
  });
}

void initializeSupabaseApp();
