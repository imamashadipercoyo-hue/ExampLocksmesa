import { useEffect, useState } from 'react';
import { CheckCircle2, Lock, RotateCcw, ShieldAlert, Trash2, Unlock, X } from 'lucide-react';
import { ApiError, apiRequest, formatDateTime, formatTime } from '../lib/api';
import type { ActivityLog, Exam, ExamSession, Student, TokenRecord, Violation } from '../types';
import { formatViolationLabel, SessionStatusText, TokenStatusText } from './StatusIndicator';

interface SessionDetailResponse {
  session: ExamSession;
  student: Student | undefined;
  exam: Exam | undefined;
  violations: Violation[];
  activities: ActivityLog[];
  tokens: TokenRecord[];
}

interface SessionDetailModalProps {
  sessionId: string | null;
  authToken: string;
  onClose: () => void;
  onNotify: (severity: 'success' | 'info' | 'warning' | 'danger', message: string) => void;
}

export function SessionDetailModal({
  sessionId,
  authToken,
  onClose,
  onNotify,
}: SessionDetailModalProps) {
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState<SessionDetailResponse | null>(null);
  const [error, setError] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockedSuccess, setUnlockedSuccess] = useState(false);
  const [locking, setLocking] = useState(false);
  const [lockReason, setLockReason] = useState('');

  // Reset Ujian (Remidi) state
  const [resetReason, setResetReason] = useState('');
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetSuccess, setResetSuccess] = useState(false);

  // Permanent delete session from DB state
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const fetchDetail = async (id: string) => {
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest<SessionDetailResponse>(`/api/sessions/${id}/detail`, {
        token: authToken,
      });
      setDetail(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memuat detail peserta.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!sessionId) {
      setDetail(null);
      setUnlockedSuccess(false);
      setResetSuccess(false);
      setConfirmResetOpen(false);
      setResetReason('');
      setConfirmDeleteOpen(false);
      return;
    }
    setUnlockedSuccess(false);
    setResetSuccess(false);
    setConfirmResetOpen(false);
    setResetReason('');
    setConfirmDeleteOpen(false);
    void fetchDetail(sessionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  if (!sessionId) return null;

  async function handleUnlock() {
    if (!sessionId) return;
    setUnlocking(true);
    setError('');
    setUnlockedSuccess(false);
    setResetSuccess(false);
    try {
      await apiRequest<{ session: ExamSession; unlocked: boolean }>(
        `/api/sessions/${sessionId}/unlock`,
        {
          method: 'POST',
          token: authToken,
        }
      );
      setUnlockedSuccess(true);
      onNotify(
        'success',
        `Kunci ujian ${detail?.student?.nama || 'peserta'} berhasil dibuka! Siswa dapat langsung melanjutkan ujian tanpa token baru.`
      );
      await fetchDetail(sessionId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal membuka kunci peserta.');
    } finally {
      setUnlocking(false);
    }
  }

  async function handleForceLock() {
    if (!sessionId) return;
    setLocking(true);
    setError('');
    setUnlockedSuccess(false);
    setResetSuccess(false);
    try {
      await apiRequest<{ session: ExamSession }>(`/api/sessions/${sessionId}/force-lock`, {
        method: 'POST',
        token: authToken,
        body: { reason: lockReason.trim() || undefined },
      });
      setLockReason('');
      onNotify(
        'warning',
        `Sesi ${detail?.student?.nama || 'peserta'} dikunci langsung secara realtime.`
      );
      await fetchDetail(sessionId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal mengunci sesi peserta.');
    } finally {
      setLocking(false);
    }
  }

  async function handleResetExam() {
    if (!sessionId) return;
    setResetting(true);
    setError('');
    setUnlockedSuccess(false);
    setResetSuccess(false);
    try {
      await apiRequest<{ session: ExamSession; reset: boolean }>(
        `/api/sessions/${sessionId}/reset`,
        {
          method: 'POST',
          token: authToken,
          body: { reason: resetReason.trim() || undefined },
        }
      );
      setConfirmResetOpen(false);
      setResetReason('');
      setResetSuccess(true);
      onNotify(
        'success',
        `Ujian ${detail?.student?.nama || 'peserta'} berhasil direset untuk REMIDI. Siswa kini dapat masuk dan mengerjakan ulang.`
      );
      await fetchDetail(sessionId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal mereset ujian peserta.');
    } finally {
      setResetting(false);
    }
  }

  async function handleDeleteSession() {
    if (!sessionId || deleting) return;
    setDeleting(true);
    setError('');
    try {
      const res = await apiRequest<{
        ok: boolean;
        sheet_sync?: { configured: boolean; synced: boolean; message: string };
      }>(`/api/sessions/${sessionId}`, {
        method: 'DELETE',
        token: authToken,
      });
      const syncNote =
        res.sheet_sync?.configured && res.sheet_sync?.synced
          ? ' dan Google Sheet diperbarui.'
          : '.';
      onNotify(
        'warning',
        `Sesi ujian ${detail?.student?.nama || 'peserta'} berhasil dihapus permanen dari database${syncNote}`
      );
      setConfirmDeleteOpen(false);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal menghapus sesi peserta dari database.');
    } finally {
      setDeleting(false);
    }
  }

  const isCompleted = detail?.session.status === 'COMPLETED';

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white border border-slate-200 rounded-xl max-w-3xl w-full max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="bg-[#0B1F3A] text-white px-5 sm:px-6 py-4 flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2 className="text-base font-bold">Detail Peserta, Buka Kunci & Reset Remidi</h2>
            <p className="text-xs text-blue-200 mt-0.5">
              Pemeriksaan pelanggaran, buka kunci langsung, atau reset ujian agar siswa dapat mengulangi untuk remidi
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] rounded-lg text-blue-200 hover:text-white hover:bg-white/10 transition-colors flex items-center justify-center"
            aria-label="Tutup detail"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-6">
          {loading && !detail ? (
            <div className="py-12 text-center text-sm text-slate-500">Memuat data peserta...</div>
          ) : error && !detail ? (
            <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
              {error}
            </div>
          ) : detail ? (
            <>
              {error && (
                <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
                  {error}
                </div>
              )}

              {/* Identity & Status Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pb-5 border-b border-slate-200">
                <div className="sm:col-span-2 space-y-1">
                  <div className="text-xs text-slate-500">
                    NIS <span className="font-mono text-slate-700">{detail.student?.nis || '-'}</span> ·{' '}
                    {detail.student?.kelas || '-'} · {detail.student?.jurusan || '-'}
                  </div>
                  <h3 className="text-xl font-bold text-slate-900">{detail.student?.nama || 'Peserta'}</h3>
                  <div className="text-xs text-slate-600">
                    Ujian: <strong className="text-slate-900">{detail.exam?.nama_ujian || '-'}</strong>
                  </div>
                </div>
                <div className="flex flex-col sm:items-end justify-center gap-1.5">
                  <SessionStatusText status={detail.session.status} />
                  <div className="text-xs text-slate-600 tabular-nums">
                    Pelanggaran:{' '}
                    <strong className="font-mono text-slate-900">{detail.session.violation_count}/3</strong> ·
                    Buka Kunci:{' '}
                    <strong className="font-mono text-slate-900">{detail.session.unlocked_count}x</strong>
                    {(detail.session.remidi_count || 0) > 0 && (
                      <>
                        {' '}
                        · Remidi:{' '}
                        <strong className="font-mono text-blue-700">{detail.session.remidi_count}x</strong>
                      </>
                    )}
                  </div>
                  <div className="text-xs text-slate-500 font-mono tabular-nums">
                    Mulai: {formatTime(detail.session.started_at)}
                  </div>
                </div>
              </div>

              {/* Direct Unlock Success Callout */}
              {unlockedSuccess && (
                <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-300 flex items-start gap-3">
                  <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="text-sm font-bold text-emerald-900">
                      Kunci Ujian Berhasil Dibuka Secara Langsung
                    </div>
                    <p className="text-xs text-emerald-800 leading-relaxed">
                      Sesi <strong>{detail.student?.nama}</strong> kini berstatus <strong>Aktif</strong> dengan
                      hitungan pelanggaran direset ke <strong>0/3</strong>. Layar siswa terbuka otomatis untuk
                      melanjutkan ujian tanpa perlu memasukkan token lagi.
                    </p>
                  </div>
                </div>
              )}

              {/* Reset Exam (Remidi) Success Callout */}
              {resetSuccess && (
                <div className="p-4 rounded-xl bg-blue-50 border border-blue-300 flex items-start gap-3">
                  <CheckCircle2 className="w-5 h-5 text-blue-700 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="text-sm font-bold text-blue-950">
                      Ujian Berhasil Direset untuk Remidi (#{detail.session.remidi_count || 1})
                    </div>
                    <p className="text-xs text-blue-900 leading-relaxed">
                      Status ujian <strong>{detail.student?.nama}</strong> kini kembali ke{' '}
                      <strong>Belum Mulai</strong> dengan pelanggaran <strong>0/3</strong>. Siswa dapat langsung
                      masuk kembali melalui Gerbang Siswa menggunakan NIS &amp; token ujian aktif untuk mengerjakan
                      ulang.
                    </p>
                  </div>
                </div>
              )}

              {/* Reset Ujian (Remidi) Box — highlighted prominently when COMPLETED, also available for full retake */}
              <div
                className={`p-4 rounded-xl border space-y-3 ${
                  isCompleted
                    ? 'bg-blue-50/80 border-blue-300'
                    : 'bg-slate-50 border-slate-200'
                }`}
              >
                <div className="flex flex-col sm:flex-row items-stretch sm:items-start justify-between gap-4">
                  <div className="space-y-1 flex-1">
                    <div className="text-sm font-bold text-[#0B1F3A] flex items-center gap-2">
                      <RotateCcw className="w-4 h-4 text-blue-700" />
                      Reset Ujian (Izinkan Mengulangi / Remidi)
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      {isCompleted
                        ? 'Siswa ini sudah berstatus Selesai. Tekan Reset Ujian agar siswa dapat masuk kembali dan mengulangi ujian untuk perbaikan nilai (Remidi).'
                        : 'Reset penuh sesi ujian peserta kembali ke status Belum Mulai (pelanggaran 0/3) agar siswa dapat memulai ulang ujian dari awal untuk remidi.'}
                    </p>
                  </div>

                  {!confirmResetOpen && (
                    <button
                      type="button"
                      onClick={() => setConfirmResetOpen(true)}
                      disabled={resetting}
                      className={`min-h-[44px] px-4 py-2.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-2 shadow-xs ${
                        isCompleted
                          ? 'bg-blue-700 hover:bg-blue-800 text-white'
                          : 'bg-white hover:bg-slate-100 text-[#0B1F3A] border border-slate-300'
                      }`}
                    >
                      <RotateCcw className="w-4 h-4" />
                      RESET UJIAN (REMIDI)
                    </button>
                  )}
                </div>

                {confirmResetOpen && (
                  <div className="pt-3 border-t border-blue-200/80 space-y-3">
                    <div>
                      <label
                        htmlFor="reset-remidi-reason"
                        className="block text-[11px] font-semibold text-slate-700 mb-1"
                      >
                        Catatan Remidi / Alasan Reset (Opsional)
                      </label>
                      <input
                        id="reset-remidi-reason"
                        type="text"
                        value={resetReason}
                        onChange={(e) => setResetReason(e.target.value)}
                        placeholder="Contoh: Remidi Nilai di Bawah KKM / Ujian Ulang"
                        className="w-full px-3 py-2 text-xs bg-white border border-blue-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmResetOpen(false);
                          setResetReason('');
                        }}
                        disabled={resetting}
                        className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors"
                      >
                        Batal
                      </button>
                      <button
                        type="button"
                        onClick={handleResetExam}
                        disabled={resetting}
                        className="min-h-[40px] px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-bold transition-colors inline-flex items-center gap-1.5"
                      >
                        <RotateCcw className={`w-3.5 h-3.5 ${resetting ? 'animate-spin' : ''}`} />
                        {resetting ? 'Mereset Ujian...' : 'Konfirmasi Reset & Izinkan Remidi'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Direct 1-Click Unlock Action Box */}
              {detail.session.status !== 'COMPLETED' && (
                <div
                  className={`p-4 rounded-xl border flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 ${
                    detail.session.status === 'LOCKED'
                      ? 'bg-emerald-50/70 border-emerald-300'
                      : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      {detail.session.status === 'LOCKED' ? (
                        <Lock className="w-4 h-4 text-red-600" />
                      ) : (
                        <Unlock className="w-4 h-4 text-emerald-700" />
                      )}
                      Buka Kunci &amp; Izinkan Lanjutkan Ujian (Tanpa Token Baru)
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Cukup tekan tombol <strong>Buka Kunci</strong>. Sesi siswa langsung terbuka secara
                      realtime, pelanggaran direset menjadi 0/3, dan siswa dapat langsung melanjutkan ujian tanpa
                      memasukkan token lagi.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleUnlock}
                    disabled={unlocking}
                    className={`min-h-[46px] px-5 py-2.5 rounded-lg disabled:opacity-50 text-white text-xs font-bold transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-2 shadow-xs ${
                      detail.session.status === 'LOCKED'
                        ? 'bg-emerald-600 hover:bg-emerald-700'
                        : 'bg-blue-700 hover:bg-blue-800'
                    }`}
                  >
                    <Unlock className="w-4 h-4" />
                    {unlocking
                      ? 'Membuka Kunci...'
                      : detail.session.status === 'LOCKED'
                      ? 'BUKA KUNCI SEKARANG'
                      : 'RESET PELANGGARAN / BUKA KUNCI'}
                  </button>
                </div>
              )}

              {/* Remote Force-Lock Box (when student is still active/warning) */}
              {detail.session.status !== 'LOCKED' && detail.session.status !== 'COMPLETED' && (
                <div className="p-4 rounded-xl bg-red-50/70 border border-red-200 flex flex-col sm:flex-row items-stretch sm:items-end justify-between gap-3">
                  <div className="flex-1 space-y-1.5">
                    <div className="text-sm font-bold text-red-900 flex items-center gap-2">
                      <Lock className="w-4 h-4 text-red-700" />
                      Kunci Paksa Layar Peserta (Realtime)
                    </div>
                    <p className="text-xs text-red-800">
                      Jika peserta terindikasi curang di ruang ujian, kunci layar mereka seketika secara
                      realtime.
                    </p>
                    <input
                      type="text"
                      value={lockReason}
                      onChange={(e) => setLockReason(e.target.value)}
                      placeholder="Alasan opsional (misal: Membuka catatan / HP kedua)"
                      className="w-full px-3 py-2 text-xs bg-white border border-red-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleForceLock}
                    disabled={locking}
                    className="min-h-[42px] px-4 py-2 rounded-lg bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    {locking ? 'Mengunci...' : 'KUNCI PAKSA'}
                  </button>
                </div>
              )}

              {/* Permanent Delete Exam Session from Database Box */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                  <div className="space-y-1 flex-1">
                    <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <Trash2 className="w-4 h-4 text-red-600" />
                      Hapus Data Sesi Ujian dari Database
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Menghapus permanen rekaman sesi ujian peserta ini beserta log pelanggarannya dari database
                      lokal &amp; Google Sheet. Siswa akan kembali berstatus <strong>Belum Login</strong>.
                    </p>
                  </div>
                  {!confirmDeleteOpen && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteOpen(true)}
                      disabled={deleting}
                      className="min-h-[42px] px-4 py-2 rounded-lg bg-white hover:bg-red-50 text-red-700 border border-red-300 text-xs font-bold transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      HAPUS DARI DATABASE
                    </button>
                  )}
                </div>

                {confirmDeleteOpen && (
                  <div className="pt-3 border-t border-red-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <p className="text-xs text-red-800 font-medium">
                      Yakin menghapus permanen sesi <strong>{detail.student?.nama}</strong> dari database?
                    </p>
                    <div className="flex items-center justify-end gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteOpen(false)}
                        disabled={deleting}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors"
                      >
                        Batal
                      </button>
                      <button
                        type="button"
                        onClick={handleDeleteSession}
                        disabled={deleting}
                        className="min-h-[38px] px-4 py-1.5 rounded-lg bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-xs font-bold transition-colors inline-flex items-center gap-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {deleting ? 'Menghapus...' : 'Ya, Hapus Permanen'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Violations List */}
              <div className="space-y-2.5">
                <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-red-600" />
                  Riwayat Pelanggaran ({detail.violations.length})
                </h4>
                {detail.violations.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3">Belum ada pelanggaran tercatat pada sesi ini.</p>
                ) : (
                  <div className="border border-slate-200 rounded-lg overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                          <th className="py-2.5 px-3">Ke-</th>
                          <th className="py-2.5 px-3">Event Terdeteksi</th>
                          <th className="py-2.5 px-3">Keterangan</th>
                          <th className="py-2.5 px-3 text-right">Waktu Server</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {detail.violations.map((v) => (
                          <tr key={v.id} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-3 font-mono font-bold text-red-700 tabular-nums">
                              #{v.violation_number}
                            </td>
                            <td className="py-2.5 px-3 font-medium text-slate-900">
                              {formatViolationLabel(v.event_type)}
                            </td>
                            <td className="py-2.5 px-3 text-slate-600">{v.detail}</td>
                            <td className="py-2.5 px-3 text-right font-mono text-slate-500 tabular-nums whitespace-nowrap">
                              {formatDateTime(v.created_at)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Token History for this participant */}
              <div className="space-y-2.5">
                <h4 className="text-sm font-bold text-slate-900">
                  Riwayat Token Peserta ({detail.tokens.length})
                </h4>
                {detail.tokens.length === 0 ? (
                  <p className="text-xs text-slate-500">Belum ada riwayat token.</p>
                ) : (
                  <div className="border border-slate-200 rounded-lg overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                          <th className="py-2.5 px-3">Kode Token</th>
                          <th className="py-2.5 px-3">Jenis</th>
                          <th className="py-2.5 px-3">Diterbitkan Oleh</th>
                          <th className="py-2.5 px-3">Status</th>
                          <th className="py-2.5 px-3 text-right">Waktu Terbit</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {detail.tokens.map((t) => (
                          <tr key={t.id}>
                            <td className="py-2.5 px-3 font-mono font-semibold text-slate-900">{t.code}</td>
                            <td className="py-2.5 px-3 text-slate-600">
                              {t.is_unlock_token ? 'Token Buka Kunci' : 'Token Ujian'}
                            </td>
                            <td className="py-2.5 px-3 text-slate-700">{t.issued_by}</td>
                            <td className="py-2.5 px-3">
                              <TokenStatusText status={t.status} />
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono text-slate-500 tabular-nums whitespace-nowrap">
                              {formatDateTime(t.issued_at)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
