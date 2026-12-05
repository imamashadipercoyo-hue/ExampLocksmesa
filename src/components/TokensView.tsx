import { useMemo, useState, type FormEvent } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  FileText,
  Globe,
  KeyRound,
  LockOpen,
  Plus,
  RefreshCw,
  Trash2,
  User,
  Users,
  XCircle,
} from 'lucide-react';
import { ApiError, apiRequest, formatDateTime } from '../lib/api';
import type { DashboardSnapshot, TokenScopeType, TokenStatus, TokenUsageMode } from '../types';
import { TokenStatusText } from './StatusIndicator';

interface TokensViewProps {
  snapshot: DashboardSnapshot;
  authToken: string;
  onNotify: (severity: 'success' | 'info' | 'warning' | 'danger', message: string) => void;
}

export function TokensView({ snapshot, authToken, onNotify }: TokensViewProps) {
  const subjects = useMemo(() => {
    const set = new Set<string>();
    for (const ex of snapshot.exams) {
      if (ex.mata_pelajaran.trim()) set.add(ex.mata_pelajaran.trim());
    }
    return Array.from(set).sort();
  }, [snapshot.exams]);

  const lockedStudentIds = useMemo(() => {
    const set = new Set<string>();
    for (const s of snapshot.sessions) {
      if (s.status === 'LOCKED') set.add(s.student_id);
    }
    return set;
  }, [snapshot.sessions]);

  const sortedStudents = useMemo(() => {
    const active = snapshot.students.filter((s) => s.status === 'AKTIF');
    return [...active].sort((a, b) => {
      const aLocked = lockedStudentIds.has(a.id) ? 0 : 1;
      const bLocked = lockedStudentIds.has(b.id) ? 0 : 1;
      if (aLocked !== bLocked) return aLocked - bLocked;
      return a.nama.localeCompare(b.nama);
    });
  }, [snapshot.students, lockedStudentIds]);

  const defaultActiveExamId = useMemo(
    () => snapshot.exams.find((ex) => ex.status === 'AKTIF')?.id || snapshot.exams[0]?.id || '',
    [snapshot.exams]
  );

  const [isUnlockToken, setIsUnlockToken] = useState(false);
  const [usageMode, setUsageMode] = useState<TokenUsageMode>('MULTI_STUDENT');
  const [scopeType, setScopeType] = useState<TokenScopeType>('ALL_EXAMS');
  const [examId, setExamId] = useState(defaultActiveExamId);
  const [targetSubject, setTargetSubject] = useState('');
  const [studentId, setStudentId] = useState('');
  const [expiryMinutes, setExpiryMinutes] = useState(120);
  const [count, setCount] = useState(1);
  const [generating, setGenerating] = useState(false);
  const [lastCreatedCodes, setLastCreatedCodes] = useState<string[]>([]);

  const [statusFilter, setStatusFilter] = useState<'ALL' | TokenStatus>('ALL');
  const [kindFilter, setKindFilter] = useState<'ALL' | 'EXAM' | 'UNLOCK'>('ALL');
  const [modeFilter, setModeFilter] = useState<'ALL' | TokenUsageMode>('ALL');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const isMultiStudent = !isUnlockToken && usageMode === 'MULTI_STUDENT';

  const filteredTokens = useMemo(() => {
    return snapshot.tokens.filter((t) => {
      if (statusFilter !== 'ALL' && t.status !== statusFilter) return false;
      if (kindFilter === 'UNLOCK' && !t.is_unlock_token) return false;
      if (kindFilter === 'EXAM' && t.is_unlock_token) return false;
      if (modeFilter !== 'ALL') {
        const tokenMode: TokenUsageMode = t.is_unlock_token ? 'SINGLE_STUDENT' : t.usage_mode || 'SINGLE_STUDENT';
        if (tokenMode !== modeFilter) return false;
      }
      return true;
    });
  }, [snapshot.tokens, statusFilter, kindFilter, modeFilter]);

  async function handleGenerate(e: FormEvent) {
    e.preventDefault();
    const resolvedExamId = examId || defaultActiveExamId;
    const resolvedSubject = targetSubject || subjects[0] || '';

    if (scopeType === 'EXAM' && !resolvedExamId) {
      onNotify('warning', 'Buat jadwal ujian terlebih dahulu sebelum menerbitkan token ujian tertentu.');
      return;
    }
    if (scopeType === 'SUBJECT' && !resolvedSubject) {
      onNotify('warning', 'Belum ada mata pelajaran pada jadwal ujian.');
      return;
    }

    setGenerating(true);
    try {
      const effectiveUsageMode: TokenUsageMode = isUnlockToken ? 'SINGLE_STUDENT' : usageMode;
      const res = await apiRequest<{ tokens: Array<{ code: string }> }>('/api/tokens/generate', {
        method: 'POST',
        token: authToken,
        body: {
          scope_type: scopeType,
          usage_mode: effectiveUsageMode,
          exam_id: scopeType === 'EXAM' ? resolvedExamId : null,
          target_subject: scopeType === 'SUBJECT' ? resolvedSubject : null,
          is_unlock_token: isUnlockToken,
          student_id: effectiveUsageMode === 'MULTI_STUDENT' ? null : studentId || null,
          expiry_minutes: expiryMinutes,
          count: effectiveUsageMode === 'MULTI_STUDENT' ? 1 : studentId ? 1 : count,
        },
      });
      const codes = res.tokens.map((t) => t.code);
      setLastCreatedCodes(codes);
      const label = isUnlockToken
        ? 'token buka kunci'
        : effectiveUsageMode === 'MULTI_STUDENT'
        ? 'token bersama (semua peserta)'
        : 'token pribadi (1 siswa)';
      const firstCode = codes[0];
      onNotify(
        'success',
        codes.length === 1 && firstCode
          ? `Berhasil membuat ${label}: ${firstCode}`
          : `Berhasil membuat ${codes.length} ${label} acak (6 karakter).`
      );
    } catch (err) {
      onNotify('danger', err instanceof ApiError ? err.message : 'Gagal membuat token.');
    } finally {
      setGenerating(false);
    }
  }

  async function handleToggleStatus(id: string, nextStatus: 'ACTIVE' | 'INVALID') {
    try {
      await apiRequest(`/api/tokens/${id}/status`, {
        method: 'PATCH',
        token: authToken,
        body: { status: nextStatus },
      });
      onNotify('info', nextStatus === 'INVALID' ? 'Token dibatalkan (INVALID).' : 'Token diaktifkan kembali.');
    } catch (err) {
      onNotify('danger', err instanceof ApiError ? err.message : 'Gagal memperbarui status token.');
    }
  }

  async function handleDeleteToken(id: string, code: string) {
    if (deletingId) return;
    setDeletingId(id);
    try {
      await apiRequest(`/api/tokens/${id}`, {
        method: 'DELETE',
        token: authToken,
      });
      setConfirmDeleteId(null);
      onNotify('warning', `Token ${code} berhasil dihapus permanen dari database.`);
    } catch (err) {
      onNotify('danger', err instanceof ApiError ? err.message : 'Gagal menghapus token dari database.');
    } finally {
      setDeletingId(null);
    }
  }

  function handleCopy(id: string, code: string) {
    navigator.clipboard.writeText(code).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    });
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-[#0B1F3A]">Manajemen Token Ujian</h1>
        <p className="text-sm text-slate-600 mt-0.5">
          Buat <strong>Token Masuk Ujian acak (6 karakter)</strong> yang valid &amp; mudah diketik di semua
          perangkat — pilih <strong>1 Token = 1 Siswa</strong> atau <strong>1 Token = Semua Peserta</strong>{' '}
          (semua ujian, mapel tertentu, atau ujian tertentu).
        </p>
      </div>

      {/* Generate Token Form */}
      <form
        onSubmit={handleGenerate}
        className="bg-white border border-slate-200 rounded-xl p-5 space-y-5"
      >
        {/* Step 1: Kategori Token */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="grid grid-cols-2 gap-2 sm:w-auto w-full">
            <button
              type="button"
              onClick={() => {
                setIsUnlockToken(false);
                setExpiryMinutes(120);
              }}
              className={`min-h-[44px] px-4 py-2.5 rounded-lg border text-xs font-semibold transition-colors flex items-center justify-center gap-2 ${
                !isUnlockToken
                  ? 'bg-[#0B1F3A] border-[#0B1F3A] text-white'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <KeyRound className="w-4 h-4 shrink-0" />
              Token Masuk Ujian
            </button>
            <button
              type="button"
              onClick={() => {
                setIsUnlockToken(true);
                setUsageMode('SINGLE_STUDENT');
                setExpiryMinutes(30);
              }}
              className={`min-h-[44px] px-4 py-2.5 rounded-lg border text-xs font-semibold transition-colors flex items-center justify-center gap-2 ${
                isUnlockToken
                  ? 'bg-amber-600 border-amber-600 text-white'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <LockOpen className="w-4 h-4 shrink-0" />
              Token Buka Kunci (Opsional)
            </button>
          </div>
          {isUnlockToken && (
            <p className="text-xs text-amber-800">
              Catatan: Pengawas/Admin juga dapat membuka kunci peserta langsung tanpa token dari menu{' '}
              <strong>Monitoring Peserta</strong>.
            </p>
          )}
        </div>

        {/* Step 2: Mode Pemakaian Token (khusus Token Masuk Ujian) */}
        {!isUnlockToken && (
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-2">
              Mode Pemakaian Token Masuk Ujian
            </label>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => {
                  setUsageMode('SINGLE_STUDENT');
                }}
                className={`text-left p-3.5 rounded-xl border transition-colors flex items-start gap-3 ${
                  usageMode === 'SINGLE_STUDENT'
                    ? 'bg-blue-50/70 border-blue-700 ring-1 ring-blue-700'
                    : 'bg-white border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div
                  className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                    usageMode === 'SINGLE_STUDENT'
                      ? 'bg-blue-700 text-white'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  <User className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-[#0B1F3A]">1 Token = 1 Siswa</div>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    Kode token bersifat pribadi dan otomatis terkunci pada 1 siswa saja. Tidak dapat dibagikan ke
                    peserta lain.
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setUsageMode('MULTI_STUDENT');
                  setStudentId('');
                  setCount(1);
                }}
                className={`text-left p-3.5 rounded-xl border transition-colors flex items-start gap-3 ${
                  usageMode === 'MULTI_STUDENT'
                    ? 'bg-blue-50/70 border-blue-700 ring-1 ring-blue-700'
                    : 'bg-white border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div
                  className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                    usageMode === 'MULTI_STUDENT'
                      ? 'bg-blue-700 text-white'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  <Users className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-[#0B1F3A]">
                    1 Token = Semua Peserta (Ujian / Mapel Tertentu)
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    Cukup 1 kode token yang dapat digunakan bersama oleh seluruh peserta untuk masuk semua ujian,
                    mapel tertentu, atau ujian tertentu hingga masa berlaku habis.
                  </p>
                </div>
              </button>
            </div>
          </div>
        )}

        {/* Step 3: Cakupan Berlaku Token */}
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-2">
            Cakupan Berlaku Token
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setScopeType('ALL_EXAMS')}
              className={`min-h-[42px] px-3 py-2.5 rounded-lg border text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 ${
                scopeType === 'ALL_EXAMS'
                  ? 'bg-blue-700 border-blue-700 text-white'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Globe className="w-3.5 h-3.5 shrink-0" />
              <span>Semua Ujian Aktif</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setScopeType('SUBJECT');
                if (!targetSubject && subjects[0]) setTargetSubject(subjects[0]);
              }}
              className={`min-h-[42px] px-3 py-2.5 rounded-lg border text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 ${
                scopeType === 'SUBJECT'
                  ? 'bg-blue-700 border-blue-700 text-white'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5 shrink-0" />
              <span>Mapel Tertentu</span>
            </button>
            <button
              type="button"
              onClick={() => setScopeType('EXAM')}
              className={`min-h-[42px] px-3 py-2.5 rounded-lg border text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 ${
                scopeType === 'EXAM'
                  ? 'bg-blue-700 border-blue-700 text-white'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span>Ujian Tertentu</span>
            </button>
          </div>
        </div>

        {/* Step 4: Dynamic Target Selector + Student/Scope Info + Expiry + Count + Submit */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end pt-3 border-t border-slate-100">
          <div className="md:col-span-4">
            {scopeType === 'ALL_EXAMS' ? (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Target Ujian
                </label>
                <div className="px-3 py-2.5 text-xs bg-blue-50/70 border border-blue-200 rounded-lg text-blue-900 font-medium">
                  Berlaku untuk seluruh ujian berstatus AKTIF ({isUnlockToken ? 'buka kunci semua mapel' : 'lintas mapel'})
                </div>
              </div>
            ) : scopeType === 'SUBJECT' ? (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Pilih Mata Pelajaran (Mapel)
                </label>
                <select
                  required
                  value={targetSubject || subjects[0] || ''}
                  onChange={(e) => setTargetSubject(e.target.value)}
                  className="w-full min-h-[40px] px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  {subjects.length === 0 ? (
                    <option value="">Belum ada mata pelajaran</option>
                  ) : (
                    subjects.map((sub) => (
                      <option key={sub} value={sub}>
                        {sub}
                      </option>
                    ))
                  )}
                </select>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Pilih Ujian Tertentu
                </label>
                <select
                  required
                  value={examId || defaultActiveExamId}
                  onChange={(e) => setExamId(e.target.value)}
                  className="w-full min-h-[40px] px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  {snapshot.exams.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      [{ex.status}] {ex.nama_ujian} — {ex.mata_pelajaran} ({ex.kelas})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="md:col-span-3">
            {isMultiStudent ? (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Target Peserta
                </label>
                <div className="px-3 py-2.5 text-xs bg-emerald-50/70 border border-emerald-200 rounded-lg text-emerald-900 font-medium flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 shrink-0 text-emerald-700" />
                  <span>Semua peserta aktif (multi-siswa)</span>
                </div>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  {isUnlockToken ? 'Target Siswa Terkunci (Opsional)' : 'Target Siswa (Opsional)'}
                </label>
                <select
                  value={studentId}
                  onChange={(e) => setStudentId(e.target.value)}
                  className="w-full min-h-[40px] px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="">
                    {isUnlockToken
                      ? 'Umum — berlaku untuk siswa terkunci pertama'
                      : 'Umum — otomatis terkunci ke siswa pertama'}
                  </option>
                  {sortedStudents.map((s) => (
                    <option key={s.id} value={s.id}>
                      {lockedStudentIds.has(s.id) ? '[TERKUNCI] ' : ''}
                      {s.nis} — {s.nama} ({s.kelas})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">Masa Berlaku</label>
            <select
              value={expiryMinutes}
              onChange={(e) => setExpiryMinutes(Number(e.target.value))}
              className="w-full min-h-[40px] px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value={15}>15 Menit</option>
              <option value={30}>30 Menit</option>
              <option value={60}>60 Menit</option>
              <option value={120}>2 Jam</option>
              <option value={240}>4 Jam</option>
              <option value={480}>8 Jam</option>
            </select>
          </div>

          <div className="md:col-span-1">
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">Jumlah</label>
            <input
              type="number"
              min={1}
              max={50}
              disabled={isMultiStudent || Boolean(studentId)}
              value={isMultiStudent || studentId ? 1 : count}
              onChange={(e) => setCount(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
              className="w-full min-h-[40px] px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-100 disabled:text-slate-500"
            />
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={generating}
              className={`w-full min-h-[42px] py-2.5 px-4 rounded-lg disabled:opacity-50 text-white text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                isUnlockToken
                  ? 'bg-amber-600 hover:bg-amber-700'
                  : 'bg-blue-700 hover:bg-blue-800'
              }`}
            >
              {isUnlockToken ? <LockOpen className="w-3.5 h-3.5" /> : <Plus className="w-4 h-4" />}
              {generating
                ? 'Membuat...'
                : isUnlockToken
                ? 'Buat Token Buka'
                : isMultiStudent
                ? 'Buat Token Bersama'
                : 'Generate Token'}
            </button>
          </div>
        </div>
        {lastCreatedCodes.length > 0 && (
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-300 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-bold text-emerald-900">
                Token Terbaru Berhasil Dibuat ({lastCreatedCodes.length} kode aktif):
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {lastCreatedCodes.slice(0, 8).map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => handleCopy(`recent-${code}`, code)}
                    className="px-2.5 py-1 rounded-lg bg-white border border-emerald-300 font-mono text-sm font-extrabold tracking-[0.2em] text-[#0B1F3A] hover:bg-emerald-100/60 transition-colors inline-flex items-center gap-1.5"
                  >
                    <span>{code}</span>
                    {copiedId === `recent-${code}` ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-slate-400" />
                    )}
                  </button>
                ))}
                {lastCreatedCodes.length > 8 && (
                  <span className="text-xs text-emerald-800 font-medium">
                    +{lastCreatedCodes.length - 8} token lainnya di tabel bawah
                  </span>
                )}
              </div>
            </div>
          </div>
        )}
      </form>

      {/* Filter Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg overflow-x-auto">
            {(['ALL', 'ACTIVE', 'USED', 'INVALID', 'EXPIRED'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  statusFilter === st ? 'bg-white text-[#0B1F3A] shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st === 'ALL' ? 'Semua' : st}
              </button>
            ))}
          </div>

          <select
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value as 'ALL' | 'EXAM' | 'UNLOCK')}
            aria-label="Filter jenis token"
            className="px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            <option value="ALL">Semua Fungsi Token</option>
            <option value="EXAM">Token Masuk Ujian</option>
            <option value="UNLOCK">Token Buka Kunci</option>
          </select>

          <select
            value={modeFilter}
            onChange={(e) => setModeFilter(e.target.value as 'ALL' | TokenUsageMode)}
            aria-label="Filter mode pemakaian token"
            className="px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            <option value="ALL">Semua Mode Pemakaian</option>
            <option value="MULTI_STUDENT">1 Token = Semua Peserta</option>
            <option value="SINGLE_STUDENT">1 Token = 1 Siswa</option>
          </select>
        </div>
        <span className="text-xs text-slate-500 font-mono tabular-nums">{filteredTokens.length} token</span>
      </div>

      {/* Token Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {filteredTokens.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500">Belum ada token pada kategori ini.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Kode & Mode Token</th>
                  <th className="py-3 px-4">Cakupan / Mapel / Ujian</th>
                  <th className="py-3 px-4">Pemakaian / Peserta</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Penerbit</th>
                  <th className="py-3 px-4 text-right">Berlaku Hingga</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredTokens.map((t) => {
                  const isShared = !t.is_unlock_token && t.usage_mode === 'MULTI_STUDENT';
                  return (
                    <tr key={t.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          {t.is_unlock_token ? (
                            <LockOpen className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          ) : isShared ? (
                            <Users className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                          ) : (
                            <KeyRound className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                          )}
                          <span className="font-mono text-sm font-extrabold text-[#0B1F3A] tracking-[0.2em]">
                            {t.code}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopy(t.id, t.code)}
                            className="p-1 text-slate-400 hover:text-slate-700 transition-colors"
                            aria-label={`Salin token ${t.code}`}
                          >
                            {copiedId === t.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                        <div
                          className={`text-[11px] font-semibold mt-0.5 ${
                            t.is_unlock_token
                              ? 'text-amber-700'
                              : isShared
                              ? 'text-emerald-700'
                              : 'text-slate-500'
                          }`}
                        >
                          {t.is_unlock_token
                            ? 'Token Buka Kunci'
                            : isShared
                            ? '1 Token = Semua Peserta'
                            : '1 Token = 1 Siswa'}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-700 max-w-[230px]">
                        <div className="font-semibold text-slate-900 truncate">
                          {t.scope_label || t.exam_nama}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {t.scope_type === 'ALL_EXAMS'
                            ? 'Universal semua ujian aktif'
                            : t.scope_type === 'SUBJECT'
                            ? 'Berdasarkan mata pelajaran'
                            : 'Ujian spesifik'}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-600">
                        {isShared ? (
                          <div>
                            <span className="text-slate-900 font-semibold font-mono tabular-nums">
                              {t.usage_count} peserta
                            </span>{' '}
                            <span className="text-slate-500">telah masuk</span>
                            <div className="text-[11px] text-emerald-700">
                              Tetap aktif dipakai bersama hingga kedaluwarsa
                            </div>
                          </div>
                        ) : t.used_by_student_nama ? (
                          <span>
                            Dipakai: <strong className="text-slate-900">{t.used_by_student_nama}</strong> (
                            {t.used_by_student_nis})
                          </span>
                        ) : t.assigned_student_nama ? (
                          <span>
                            Khusus: <strong className="text-slate-900">{t.assigned_student_nama}</strong> (
                            {t.assigned_student_nis})
                          </span>
                        ) : (
                          <span className="text-slate-400">Belum digunakan</span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <TokenStatusText status={t.status} />
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-slate-800 font-medium">{t.issued_by}</div>
                        <div className="text-slate-400 text-[11px] font-mono tabular-nums">
                          {formatDateTime(t.issued_at)}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateTime(t.expires_at)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {confirmDeleteId === t.id ? (
                            <>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                disabled={deletingId === t.id}
                                className="px-2 py-1 rounded-md border border-slate-300 text-slate-600 hover:bg-slate-50 text-xs font-semibold"
                              >
                                Batal
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteToken(t.id, t.code)}
                                disabled={deletingId === t.id}
                                className="px-2.5 py-1 rounded-md bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1"
                              >
                                <Trash2 className="w-3 h-3" />
                                {deletingId === t.id ? 'Menghapus...' : 'Hapus'}
                              </button>
                            </>
                          ) : (
                            <>
                              {t.status === 'ACTIVE' ? (
                                <button
                                  type="button"
                                  onClick={() => handleToggleStatus(t.id, 'INVALID')}
                                  className="px-2.5 py-1 rounded-md text-red-700 hover:bg-red-50 border border-red-200 text-xs font-semibold inline-flex items-center gap-1 transition-colors"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  Batalkan
                                </button>
                              ) : t.status === 'INVALID' || t.status === 'EXPIRED' ? (
                                <button
                                  type="button"
                                  onClick={() => handleToggleStatus(t.id, 'ACTIVE')}
                                  className="px-2.5 py-1 rounded-md text-emerald-700 hover:bg-emerald-50 border border-emerald-200 text-xs font-semibold inline-flex items-center gap-1 transition-colors"
                                >
                                  <RefreshCw className="w-3.5 h-3.5" />
                                  Aktifkan
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(t.id)}
                                className="p-1.5 rounded-md text-slate-400 hover:text-red-700 hover:bg-red-50 border border-transparent hover:border-red-200 transition-colors"
                                title={`Hapus permanen token ${t.code} dari database`}
                                aria-label={`Hapus token ${t.code}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
