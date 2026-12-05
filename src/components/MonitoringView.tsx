import { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Filter,
  Printer,
  RotateCcw,
  Search,
  Trash2,
  Unlock,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { ApiError, apiRequest, formatTime } from '../lib/api';
import { downloadExcelWorkbook } from '../lib/excel';
import type { DashboardSnapshot, EnrichedSession, SessionStatus, StaffUser, Student } from '../types';
import { BrandMark } from './BrandMark';
import { SessionStatusText } from './StatusIndicator';

interface MonitoringViewProps {
  snapshot: DashboardSnapshot;
  currentUser: StaffUser;
  authToken: string;
  onSelectSession: (sessionId: string) => void;
  onNotify?: (severity: 'success' | 'info' | 'warning' | 'danger', message: string) => void;
}

const STATUS_FILTERS: Array<{ key: 'ALL' | SessionStatus; label: string }> = [
  { key: 'ALL', label: 'Semua' },
  { key: 'ACTIVE', label: 'Aktif' },
  { key: 'WARNING', label: 'Warning' },
  { key: 'LOCKED', label: 'Terkunci' },
  { key: 'COMPLETED', label: 'Selesai' },
  { key: 'NOT_STARTED', label: 'Belum Mulai' },
];

const STATUS_LABELS: Record<SessionStatus, string> = {
  ACTIVE: 'Aktif',
  WARNING: 'Warning',
  LOCKED: 'Terkunci',
  COMPLETED: 'Selesai',
  NOT_STARTED: 'Belum Mulai',
};

interface MajorOption {
  value: string;
  label: string;
  matchTokens: string[];
}

function normalizeText(value: string | null | undefined): string {
  return String(value ?? '').trim().toLowerCase();
}

function sanitizeFileSegment(value: string): string {
  return value
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
}

type MonitoringViewMode = 'LOGGED_IN' | 'NOT_LOGGED_IN';
type PageLimitOption = 50 | 100 | 550 | 'ALL';

const PAGE_LIMIT_OPTIONS: Array<{ value: PageLimitOption; label: string }> = [
  { value: 50, label: '50' },
  { value: 100, label: '100' },
  { value: 550, label: '550' },
  { value: 'ALL', label: 'Semua' },
];

interface ReportStats {
  total: number;
  active: number;
  warning: number;
  locked: number;
  completed: number;
  notStarted: number;
  totalViolations: number;
}

interface MonitoringReportDocumentProps {
  mode: MonitoringViewMode;
  rows: EnrichedSession[];
  notLoggedInRows: Student[];
  stats: ReportStats;
  jurusanLabel: string;
  kelasLabel: string;
  examLabel: string;
  statusLabel: string;
  searchQuery: string;
  roomNote: string;
  headOfCommittee: string;
  printedAt: Date;
  currentUser: StaffUser;
}

function MonitoringReportDocument({
  mode,
  rows,
  notLoggedInRows,
  stats,
  jurusanLabel,
  kelasLabel,
  examLabel,
  statusLabel,
  searchQuery,
  roomNote,
  headOfCommittee,
  printedAt,
  currentUser,
}: MonitoringReportDocumentProps) {
  const printedDateLong = printedAt.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const printedDateTime = printedAt.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  return (
    <div className="bg-white text-slate-900 text-xs leading-relaxed">
      {/* Official School Letterhead */}
      <div className="flex items-center justify-between gap-4 pb-3 border-b-2 border-[#0B1F3A]">
        <div className="flex items-center gap-3.5">
          <BrandMark size="md" />
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
              Pemerintah Provinsi Jawa Timur • Dinas Pendidikan
            </div>
            <div className="text-base font-extrabold text-[#0B1F3A] tracking-tight">
              SMK NEGERI 1 JEMBER — UJIAN LOCK SMESA
            </div>
            <div className="text-[11px] text-slate-600">
              {mode === 'NOT_LOGGED_IN'
                ? 'Daftar Siswa Belum Login Ujian (Berdasarkan Kelas) • Ujian Tertib, Data Terpantau, Integritas Terjaga'
                : 'Laporan Monitoring Peserta Ujian Realtime • Ujian Tertib, Data Terpantau, Integritas Terjaga'}
            </div>
          </div>
        </div>
        <div className="text-right text-[11px] text-slate-600 shrink-0">
          <div className="font-semibold text-[#0B1F3A]">Waktu Cetak</div>
          <div className="font-mono tabular-nums">{printedDateTime} WIB</div>
          <div className="mt-0.5">
            Petugas: <span className="font-semibold text-slate-800">{currentUser.full_name}</span>
          </div>
        </div>
      </div>

      {/* Active Filter Summary Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-2 py-3 border-b border-slate-200 text-[11px]">
        <div>
          <span className="text-slate-500">Jurusan:</span>{' '}
          <span className="font-semibold text-slate-900">{jurusanLabel}</span>
        </div>
        <div>
          <span className="text-slate-500">Kelas:</span>{' '}
          <span className="font-semibold text-slate-900">{kelasLabel}</span>
        </div>
        <div>
          <span className="text-slate-500">Ujian:</span>{' '}
          <span className="font-semibold text-slate-900">{examLabel}</span>
        </div>
        <div>
          <span className="text-slate-500">Kategori:</span>{' '}
          <span className="font-semibold text-slate-900">
            {mode === 'NOT_LOGGED_IN' ? 'Siswa Belum Login' : statusLabel}
          </span>
        </div>
        {roomNote.trim() && (
          <div className="col-span-2">
            <span className="text-slate-500">Ruang / Catatan:</span>{' '}
            <span className="font-semibold text-slate-900">{roomNote.trim()}</span>
          </div>
        )}
        {searchQuery.trim() && (
          <div className="col-span-2">
            <span className="text-slate-500">Kata Kunci:</span>{' '}
            <span className="font-semibold text-slate-900">&ldquo;{searchQuery.trim()}&rdquo;</span>
          </div>
        )}
      </div>

      {mode === 'NOT_LOGGED_IN' ? (
        <>
          <div className="py-3">
            <div className="inline-block border border-slate-300 rounded px-3 py-1.5">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">Total Siswa Belum Login</div>
              <div className="text-sm font-extrabold font-mono tabular-nums text-amber-700">
                {notLoggedInRows.length} siswa
              </div>
            </div>
          </div>

          <table className="w-full text-left border-collapse border border-slate-300 text-[11px]">
            <thead>
              <tr className="bg-[#0B1F3A] text-white">
                <th className="py-2 px-2 border border-slate-400 text-center w-10">No</th>
                <th className="py-2 px-2 border border-slate-400">NIS</th>
                <th className="py-2 px-2 border border-slate-400">Nama Siswa</th>
                <th className="py-2 px-2 border border-slate-400">Kelas</th>
                <th className="py-2 px-2 border border-slate-400">Jurusan</th>
                <th className="py-2 px-2 border border-slate-400 text-center">Status Login</th>
              </tr>
            </thead>
            <tbody>
              {notLoggedInRows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 px-3 text-center text-slate-500 border border-slate-300">
                    Seluruh siswa pada filter ini sudah login.
                  </td>
                </tr>
              ) : (
                notLoggedInRows.map((st, index) => (
                  <tr key={st.id} className={index % 2 === 1 ? 'bg-slate-50/70' : 'bg-white'}>
                    <td className="py-1.5 px-2 border border-slate-300 text-center font-mono tabular-nums">
                      {index + 1}
                    </td>
                    <td className="py-1.5 px-2 border border-slate-300 font-mono tabular-nums whitespace-nowrap">
                      {st.nis}
                    </td>
                    <td className="py-1.5 px-2 border border-slate-300 font-semibold text-slate-900">
                      {st.nama}
                    </td>
                    <td className="py-1.5 px-2 border border-slate-300 whitespace-nowrap font-medium">
                      {st.kelas}
                    </td>
                    <td className="py-1.5 px-2 border border-slate-300">{st.jurusan || '—'}</td>
                    <td className="py-1.5 px-2 border border-slate-300 text-center font-semibold text-amber-700 whitespace-nowrap">
                      Belum Login
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </>
      ) : (
        <>
          {/* Filtered Summary Strip */}
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 py-3">
            <div className="border border-slate-300 rounded px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">Total Peserta</div>
              <div className="text-sm font-extrabold font-mono tabular-nums text-[#0B1F3A]">{stats.total}</div>
            </div>
            <div className="border border-slate-300 rounded px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">Aktif</div>
              <div className="text-sm font-extrabold font-mono tabular-nums text-emerald-700">{stats.active}</div>
            </div>
            <div className="border border-slate-300 rounded px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">Warning</div>
              <div className="text-sm font-extrabold font-mono tabular-nums text-amber-700">{stats.warning}</div>
            </div>
            <div className="border border-slate-300 rounded px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">Terkunci</div>
              <div className="text-sm font-extrabold font-mono tabular-nums text-red-700">{stats.locked}</div>
            </div>
            <div className="border border-slate-300 rounded px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">Selesai</div>
              <div className="text-sm font-extrabold font-mono tabular-nums text-blue-700">{stats.completed}</div>
            </div>
            <div className="border border-slate-300 rounded px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">Total Pelanggaran</div>
              <div className="text-sm font-extrabold font-mono tabular-nums text-slate-900">
                {stats.totalViolations}
              </div>
            </div>
          </div>

          {/* Report Data Table */}
          <table className="w-full text-left border-collapse border border-slate-300 text-[11px]">
            <thead>
              <tr className="bg-[#0B1F3A] text-white">
                <th className="py-2 px-2 border border-slate-400 text-center w-8">No</th>
                <th className="py-2 px-2 border border-slate-400">NIS</th>
                <th className="py-2 px-2 border border-slate-400">Nama Siswa</th>
                <th className="py-2 px-2 border border-slate-400">Kelas</th>
                <th className="py-2 px-2 border border-slate-400">Jurusan</th>
                <th className="py-2 px-2 border border-slate-400">Ujian / Mapel</th>
                <th className="py-2 px-2 border border-slate-400 text-center">Mulai</th>
                <th className="py-2 px-2 border border-slate-400 text-center">Status</th>
                <th className="py-2 px-2 border border-slate-400 text-center">Pelanggaran</th>
                <th className="py-2 px-2 border border-slate-400">Aktivitas Terakhir</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-6 px-3 text-center text-slate-500 border border-slate-300">
                    Tidak ada data peserta yang sesuai dengan filter laporan.
                  </td>
                </tr>
              ) : (
                rows.map((s, index) => (
                  <tr
                    key={s.session_id}
                    className={
                      s.status === 'LOCKED'
                        ? 'bg-red-50'
                        : index % 2 === 1
                        ? 'bg-slate-50/70'
                        : 'bg-white'
                    }
                  >
                    <td className="py-1.5 px-2 border border-slate-300 text-center font-mono tabular-nums">
                      {index + 1}
                    </td>
                    <td className="py-1.5 px-2 border border-slate-300 font-mono tabular-nums whitespace-nowrap">
                      {s.student_nis}
                    </td>
                    <td className="py-1.5 px-2 border border-slate-300 font-semibold text-slate-900">
                      {s.student_nama}
                    </td>
                    <td className="py-1.5 px-2 border border-slate-300 whitespace-nowrap font-medium">
                      {s.student_kelas}
                    </td>
                    <td className="py-1.5 px-2 border border-slate-300">{s.student_jurusan || '—'}</td>
                    <td className="py-1.5 px-2 border border-slate-300">
                      <div className="font-medium text-slate-900">{s.exam_mapel}</div>
                      <div className="text-[10px] text-slate-500">{s.exam_nama}</div>
                    </td>
                    <td className="py-1.5 px-2 border border-slate-300 text-center font-mono tabular-nums whitespace-nowrap">
                      {formatTime(s.started_at)}
                    </td>
                    <td className="py-1.5 px-2 border border-slate-300 text-center font-semibold whitespace-nowrap">
                      <span
                        className={
                          s.status === 'LOCKED'
                            ? 'text-red-700'
                            : s.status === 'WARNING'
                            ? 'text-amber-700'
                            : s.status === 'ACTIVE'
                            ? 'text-emerald-700'
                            : s.status === 'COMPLETED'
                            ? 'text-blue-700'
                            : 'text-slate-600'
                        }
                      >
                        {STATUS_LABELS[s.status]}
                      </span>
                    </td>
                    <td className="py-1.5 px-2 border border-slate-300 text-center font-mono tabular-nums font-bold">
                      {s.violation_count}/3
                    </td>
                    <td className="py-1.5 px-2 border border-slate-300">
                      <div>{s.last_activity || '—'}</div>
                      <div className="text-[10px] font-mono text-slate-500">
                        {formatTime(s.last_activity_at)}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </>
      )}

      {/* Official Signature Footer */}
      <div className="mt-8 grid grid-cols-2 gap-8 text-[11px] break-inside-avoid">
        <div className="text-center">
          <div className="text-slate-600">Mengetahui,</div>
          <div className="font-semibold text-slate-900">Ketua Panitia Ujian SMK Negeri 1 Jember</div>
          <div className="h-16" />
          <div className="font-bold text-slate-900 underline underline-offset-4">
            {headOfCommittee.trim() || '................................................'}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">NIP. ........................................</div>
        </div>
        <div className="text-center">
          <div className="text-slate-600">Jember, {printedDateLong}</div>
          <div className="font-semibold text-slate-900">
            {currentUser.role === 'ADMIN' ? 'Administrator / Panitia Ujian' : 'Pengawas Ruang Ujian'}
          </div>
          <div className="h-16" />
          <div className="font-bold text-slate-900 underline underline-offset-4">
            {currentUser.full_name}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">
            Username: {currentUser.username} ({currentUser.role})
          </div>
        </div>
      </div>
    </div>
  );
}

export function MonitoringView({
  snapshot,
  currentUser,
  authToken,
  onSelectSession,
  onNotify,
}: MonitoringViewProps) {
  const [viewMode, setViewMode] = useState<MonitoringViewMode>('LOGGED_IN');
  const [pageLimit, setPageLimit] = useState<PageLimitOption>(50);
  const [currentPage, setCurrentPage] = useState(1);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | SessionStatus>('ALL');
  const [jurusanFilter, setJurusanFilter] = useState('ALL');
  const [kelasFilter, setKelasFilter] = useState('ALL');
  const [examFilter, setExamFilter] = useState('ALL');
  const [exportingExcel, setExportingExcel] = useState(false);

  // Reset Ujian (Remidi) modal state
  const [resetTarget, setResetTarget] = useState<
    | { mode: 'SINGLE'; session: EnrichedSession }
    | { mode: 'BULK'; sessions: EnrichedSession[] }
    | null
  >(null);
  const [resetReason, setResetReason] = useState('');
  const [resetting, setResetting] = useState(false);

  // Permanent Delete Session from Database modal state
  const [deleteTarget, setDeleteTarget] = useState<
    | { mode: 'SINGLE'; session: EnrichedSession }
    | { mode: 'BULK'; sessions: EnrichedSession[] }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);

  // Print preview modal state
  const [previewOpen, setPreviewOpen] = useState(false);
  const [roomNote, setRoomNote] = useState('');
  const [headOfCommittee, setHeadOfCommittee] = useState('');
  const [printedAt, setPrintedAt] = useState<Date>(() => new Date());

  // Build deduplicated Jurusan options from master majors + students + sessions
  const majorOptions = useMemo<MajorOption[]>(() => {
    const map = new Map<string, MajorOption>();

    for (const m of snapshot.majors || []) {
      const nama = m.nama_jurusan?.trim();
      const kode = m.kode?.trim();
      if (!nama) continue;
      const key = normalizeText(nama);
      const tokens = new Set<string>([key]);
      if (kode) tokens.add(normalizeText(kode));
      map.set(key, {
        value: nama,
        label: kode && normalizeText(kode) !== key ? `${kode} — ${nama}` : nama,
        matchTokens: Array.from(tokens),
      });
    }

    const extraJurusan: string[] = [];
    for (const st of snapshot.students || []) {
      if (st.jurusan?.trim()) extraJurusan.push(st.jurusan.trim());
    }
    for (const s of snapshot.sessions || []) {
      if (s.student_jurusan?.trim()) extraJurusan.push(s.student_jurusan.trim());
    }

    for (const raw of extraJurusan) {
      const norm = normalizeText(raw);
      if (!norm) continue;
      const alreadyMatched = Array.from(map.values()).some((opt) =>
        opt.matchTokens.includes(norm)
      );
      if (!alreadyMatched) {
        map.set(norm, {
          value: raw,
          label: raw,
          matchTokens: [norm],
        });
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      a.label.localeCompare(b.label, 'id-ID', { sensitivity: 'base' })
    );
  }, [snapshot.majors, snapshot.students, snapshot.sessions]);

  const selectedMajorOption = useMemo(
    () => majorOptions.find((m) => m.value === jurusanFilter) || null,
    [majorOptions, jurusanFilter]
  );

  const matchesMajor = (rawJurusan: string | null | undefined): boolean => {
    if (jurusanFilter === 'ALL') return true;
    const norm = normalizeText(rawJurusan);
    if (!norm) return false;
    if (selectedMajorOption) {
      return selectedMajorOption.matchTokens.includes(norm);
    }
    return norm === normalizeText(jurusanFilter);
  };

  // Build deduplicated Kelas options (narrowed automatically by selected Jurusan)
  const kelasOptions = useMemo<string[]>(() => {
    const set = new Set<string>();
    for (const st of snapshot.students || []) {
      if (!st.kelas?.trim()) continue;
      if (jurusanFilter !== 'ALL' && !matchesMajor(st.jurusan)) continue;
      set.add(st.kelas.trim());
    }
    for (const s of snapshot.sessions || []) {
      if (!s.student_kelas?.trim()) continue;
      if (jurusanFilter !== 'ALL' && !matchesMajor(s.student_jurusan)) continue;
      set.add(s.student_kelas.trim());
    }
    return Array.from(set).sort((a, b) =>
      a.localeCompare(b, 'id-ID', { numeric: true, sensitivity: 'base' })
    );
  }, [snapshot.students, snapshot.sessions, jurusanFilter, selectedMajorOption]);

  // Reset kelasFilter automatically if selected class is no longer in the active Jurusan
  useEffect(() => {
    if (kelasFilter !== 'ALL' && !kelasOptions.includes(kelasFilter)) {
      setKelasFilter('ALL');
    }
  }, [kelasFilter, kelasOptions]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return snapshot.sessions.filter((s) => {
      if (statusFilter !== 'ALL' && s.status !== statusFilter) return false;
      if (jurusanFilter !== 'ALL' && !matchesMajor(s.student_jurusan)) return false;
      if (kelasFilter !== 'ALL' && normalizeText(s.student_kelas) !== normalizeText(kelasFilter)) {
        return false;
      }
      if (examFilter !== 'ALL' && s.exam_id !== examFilter) return false;
      if (!q) return true;
      return (
        s.student_nama.toLowerCase().includes(q) ||
        s.student_nis.toLowerCase().includes(q) ||
        s.student_kelas.toLowerCase().includes(q) ||
        (s.student_jurusan || '').toLowerCase().includes(q) ||
        s.exam_nama.toLowerCase().includes(q) ||
        s.exam_mapel.toLowerCase().includes(q)
      );
    });
  }, [snapshot.sessions, search, statusFilter, jurusanFilter, kelasFilter, examFilter, selectedMajorOption]);

  const reportStats = useMemo<ReportStats>(() => {
    let active = 0;
    let warning = 0;
    let locked = 0;
    let completed = 0;
    let notStarted = 0;
    let totalViolations = 0;

    for (const s of filtered) {
      if (s.status === 'ACTIVE') active += 1;
      else if (s.status === 'WARNING') warning += 1;
      else if (s.status === 'LOCKED') locked += 1;
      else if (s.status === 'COMPLETED') completed += 1;
      else notStarted += 1;
      totalViolations += s.violation_count || 0;
    }

    return {
      total: filtered.length,
      active,
      warning,
      locked,
      completed,
      notStarted,
      totalViolations,
    };
  }, [filtered]);

  // Compute active students who have NOT logged in yet (overall or for selected examFilter)
  const loggedInStudentIds = useMemo(() => {
    const set = new Set<string>();
    for (const s of snapshot.sessions) {
      if (examFilter !== 'ALL' && s.exam_id !== examFilter) continue;
      set.add(s.student_id);
    }
    return set;
  }, [snapshot.sessions, examFilter]);

  const notLoggedInBase = useMemo<Student[]>(() => {
    return snapshot.students
      .filter((st) => st.status === 'AKTIF' && !loggedInStudentIds.has(st.id))
      .sort((a, b) => {
        const clsCmp = a.kelas.localeCompare(b.kelas, 'id-ID', { numeric: true, sensitivity: 'base' });
        if (clsCmp !== 0) return clsCmp;
        return a.nama.localeCompare(b.nama, 'id-ID', { sensitivity: 'base' });
      });
  }, [snapshot.students, loggedInStudentIds]);

  // Class breakdown for Not Logged In (respecting active Jurusan & Ujian filter, before Kelas filter)
  const notLoggedInByClass = useMemo<Array<{ kelas: string; count: number }>>(() => {
    const counts = new Map<string, number>();
    for (const st of notLoggedInBase) {
      if (jurusanFilter !== 'ALL' && !matchesMajor(st.jurusan)) continue;
      const kls = st.kelas.trim() || 'Tanpa Kelas';
      counts.set(kls, (counts.get(kls) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([kelas, count]) => ({ kelas, count }))
      .sort((a, b) => a.kelas.localeCompare(b.kelas, 'id-ID', { numeric: true, sensitivity: 'base' }));
  }, [notLoggedInBase, jurusanFilter, selectedMajorOption]);

  const filteredNotLoggedIn = useMemo<Student[]>(() => {
    const q = search.trim().toLowerCase();
    return notLoggedInBase.filter((st) => {
      if (jurusanFilter !== 'ALL' && !matchesMajor(st.jurusan)) return false;
      if (kelasFilter !== 'ALL' && normalizeText(st.kelas) !== normalizeText(kelasFilter)) {
        return false;
      }
      if (!q) return true;
      return (
        st.nama.toLowerCase().includes(q) ||
        st.nis.toLowerCase().includes(q) ||
        st.kelas.toLowerCase().includes(q) ||
        (st.jurusan || '').toLowerCase().includes(q)
      );
    });
  }, [notLoggedInBase, jurusanFilter, kelasFilter, search, selectedMajorOption]);

  // Reset to page 1 whenever active dataset, filters, or page limit change
  useEffect(() => {
    setCurrentPage(1);
  }, [viewMode, pageLimit, statusFilter, jurusanFilter, kelasFilter, examFilter, search]);

  const activeTotalCount =
    viewMode === 'LOGGED_IN' ? filtered.length : filteredNotLoggedIn.length;

  const totalPages = useMemo(() => {
    if (pageLimit === 'ALL' || activeTotalCount === 0) return 1;
    return Math.max(1, Math.ceil(activeTotalCount / pageLimit));
  }, [pageLimit, activeTotalCount]);

  const safeCurrentPage = Math.min(currentPage, totalPages);

  const pageRange = useMemo(() => {
    if (activeTotalCount === 0) return { start: 0, end: 0 };
    if (pageLimit === 'ALL') return { start: 1, end: activeTotalCount };
    const startIdx = (safeCurrentPage - 1) * pageLimit;
    return {
      start: startIdx + 1,
      end: Math.min(activeTotalCount, startIdx + pageLimit),
    };
  }, [activeTotalCount, pageLimit, safeCurrentPage]);

  const paginatedSessions = useMemo(() => {
    if (pageLimit === 'ALL') return filtered;
    const startIdx = (safeCurrentPage - 1) * pageLimit;
    return filtered.slice(startIdx, startIdx + pageLimit);
  }, [filtered, pageLimit, safeCurrentPage]);

  const paginatedNotLoggedIn = useMemo(() => {
    if (pageLimit === 'ALL') return filteredNotLoggedIn;
    const startIdx = (safeCurrentPage - 1) * pageLimit;
    return filteredNotLoggedIn.slice(startIdx, startIdx + pageLimit);
  }, [filteredNotLoggedIn, pageLimit, safeCurrentPage]);

  const hasActiveFilter =
    statusFilter !== 'ALL' ||
    jurusanFilter !== 'ALL' ||
    kelasFilter !== 'ALL' ||
    examFilter !== 'ALL' ||
    search.trim().length > 0;

  const activeJurusanLabel =
    jurusanFilter === 'ALL' ? 'Semua Jurusan' : selectedMajorOption?.label || jurusanFilter;
  const activeKelasLabel = kelasFilter === 'ALL' ? 'Semua Kelas' : kelasFilter;
  const activeExamLabel =
    examFilter === 'ALL'
      ? 'Semua Ujian'
      : snapshot.exams.find((e) => e.id === examFilter)?.nama_ujian || examFilter;
  const activeStatusLabel =
    viewMode === 'NOT_LOGGED_IN'
      ? 'Belum Login'
      : STATUS_FILTERS.find((f) => f.key === statusFilter)?.label || 'Semua';

  function handleResetFilters() {
    setStatusFilter('ALL');
    setJurusanFilter('ALL');
    setKelasFilter('ALL');
    setExamFilter('ALL');
    setSearch('');
  }

  function handleOpenPrintPreview() {
    setPrintedAt(new Date());
    setPreviewOpen(true);
  }

  function handleExecutePrint() {
    setPrintedAt(new Date());
    // Wait one animation frame so timestamp updates before native print dialog opens
    requestAnimationFrame(() => {
      window.print();
    });
  }

  async function handleExportExcel() {
    if (exportingExcel) return;
    setExportingExcel(true);
    try {
      const now = new Date();
      const dateStamp = now.toISOString().slice(0, 10);
      const segments = [
        viewMode === 'NOT_LOGGED_IN' ? 'Siswa-Belum-Login-SMESA' : 'Laporan-Monitoring-SMESA',
      ];
      if (jurusanFilter !== 'ALL') segments.push(sanitizeFileSegment(jurusanFilter));
      if (kelasFilter !== 'ALL') segments.push(sanitizeFileSegment(kelasFilter));
      segments.push(dateStamp);
      const fileName = `${segments.filter(Boolean).join('-')}.xlsx`;

      if (viewMode === 'NOT_LOGGED_IN') {
        const notLoginRows = filteredNotLoggedIn.map((st, idx) => [
          idx + 1,
          st.nis,
          st.nama,
          st.kelas,
          st.jurusan || '-',
          'Belum Login',
        ]);
        const summaryRows: Array<Array<string | number>> = [
          ['Sekolah', 'SMK Negeri 1 Jember — UJIAN LOCK SMESA'],
          ['Kategori Laporan', 'Daftar Siswa Belum Login'],
          ['Waktu Ekspor', now.toLocaleString('id-ID')],
          ['Petugas', `${currentUser.full_name} (${currentUser.role})`],
          ['Filter Jurusan', activeJurusanLabel],
          ['Filter Kelas', activeKelasLabel],
          ['Filter Ujian', activeExamLabel],
          ['Kata Kunci', search.trim() || '-'],
          ['Total Siswa Belum Login', filteredNotLoggedIn.length],
        ];
        await downloadExcelWorkbook(fileName, [
          {
            name: 'Siswa Belum Login',
            headers: ['No', 'NIS', 'Nama Siswa', 'Kelas', 'Jurusan', 'Status Login'],
            rows: notLoginRows,
            widths: [6, 16, 30, 18, 28, 16],
          },
          {
            name: 'Ringkasan',
            headers: ['Keterangan', 'Nilai'],
            rows: summaryRows,
            widths: [28, 46],
          },
        ]);
        onNotify?.(
          'success',
          `Daftar siswa belum login berhasil diunduh (${filteredNotLoggedIn.length} siswa).`
        );
      } else {
        const monitoringRows = filtered.map((s, idx) => [
          idx + 1,
          s.student_nis,
          s.student_nama,
          s.student_kelas,
          s.student_jurusan || '-',
          s.exam_nama,
          s.exam_mapel,
          formatTime(s.started_at),
          STATUS_LABELS[s.status],
          s.violation_count,
          s.unlocked_count,
          s.last_activity || '-',
          formatTime(s.last_activity_at),
        ]);

        const summaryRows: Array<Array<string | number>> = [
          ['Sekolah', 'SMK Negeri 1 Jember — UJIAN LOCK SMESA'],
          ['Waktu Ekspor', now.toLocaleString('id-ID')],
          ['Petugas', `${currentUser.full_name} (${currentUser.role})`],
          ['Filter Jurusan', activeJurusanLabel],
          ['Filter Kelas', activeKelasLabel],
          ['Filter Ujian', activeExamLabel],
          ['Filter Status', activeStatusLabel],
          ['Kata Kunci', search.trim() || '-'],
          ['Ruang / Catatan', roomNote.trim() || '-'],
          ['Total Peserta Ditampilkan', reportStats.total],
          ['Peserta Aktif', reportStats.active],
          ['Peserta Warning', reportStats.warning],
          ['Peserta Terkunci', reportStats.locked],
          ['Peserta Selesai', reportStats.completed],
          ['Belum Mulai', reportStats.notStarted],
          ['Total Pelanggaran', reportStats.totalViolations],
        ];

        await downloadExcelWorkbook(fileName, [
          {
            name: 'Monitoring Peserta',
            headers: [
              'No',
              'NIS',
              'Nama Siswa',
              'Kelas',
              'Jurusan',
              'Nama Ujian',
              'Mata Pelajaran',
              'Waktu Mulai',
              'Status',
              'Pelanggaran',
              'Jumlah Buka Kunci',
              'Aktivitas Terakhir',
              'Waktu Aktivitas',
            ],
            rows: monitoringRows,
            widths: [6, 15, 28, 16, 26, 26, 22, 13, 14, 13, 17, 36, 15],
          },
          {
            name: 'Ringkasan Laporan',
            headers: ['Keterangan', 'Nilai'],
            rows: summaryRows,
            widths: [28, 46],
          },
        ]);

        onNotify?.(
          'success',
          `Laporan Excel berhasil diunduh (${filtered.length} peserta sesuai filter).`
        );
      }
    } catch (err) {
      onNotify?.(
        'danger',
        err instanceof Error ? err.message : 'Gagal mengekspor laporan Excel.'
      );
    } finally {
      setExportingExcel(false);
    }
  }

  const completedInView = useMemo(
    () => filtered.filter((s) => s.status === 'COMPLETED'),
    [filtered]
  );

  async function handleConfirmReset() {
    if (!resetTarget || resetting) return;
    setResetting(true);
    try {
      if (resetTarget.mode === 'SINGLE') {
        await apiRequest(`/api/sessions/${resetTarget.session.session_id}/reset`, {
          method: 'POST',
          token: authToken,
          body: { reason: resetReason.trim() || undefined },
        });
        onNotify?.(
          'success',
          `Ujian ${resetTarget.session.student_nama} berhasil direset untuk REMIDI. Siswa kini dapat mengulangi ujian.`
        );
      } else {
        const res = await apiRequest<{ reset_count: number; skipped: number }>(
          '/api/sessions/reset-bulk',
          {
            method: 'POST',
            token: authToken,
            body: {
              session_ids: resetTarget.sessions.map((s) => s.session_id),
              reason: resetReason.trim() || undefined,
            },
          }
        );
        onNotify?.(
          'success',
          `Berhasil mereset ${res.reset_count} peserta untuk REMIDI. Siswa dapat masuk dan mengulangi ujian kembali.`
        );
      }
      setResetTarget(null);
      setResetReason('');
    } catch (err) {
      onNotify?.(
        'danger',
        err instanceof ApiError ? err.message : 'Gagal mereset ujian peserta.'
      );
    } finally {
      setResetting(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      if (deleteTarget.mode === 'SINGLE') {
        const res = await apiRequest<{
          ok: boolean;
          sheet_sync?: { configured: boolean; synced: boolean; message: string };
        }>(`/api/sessions/${deleteTarget.session.session_id}`, {
          method: 'DELETE',
          token: authToken,
        });
        const syncNote =
          res.sheet_sync?.configured && res.sheet_sync?.synced
            ? ' & Google Sheet diperbarui.'
            : '.';
        onNotify?.(
          'warning',
          `Sesi ${deleteTarget.session.student_nama} berhasil dihapus dari database${syncNote}`
        );
      } else {
        const res = await apiRequest<{
          ok: boolean;
          deleted_count: number;
          skipped: number;
          sheet_sync?: { configured: boolean; synced: boolean; message: string };
        }>('/api/sessions/delete-bulk', {
          method: 'POST',
          token: authToken,
          body: {
            session_ids: deleteTarget.sessions.map((s) => s.session_id),
          },
        });
        const syncNote =
          res.sheet_sync?.configured && res.sheet_sync?.synced
            ? ' & Google Sheet diperbarui.'
            : '.';
        onNotify?.(
          'warning',
          `Berhasil menghapus permanen ${res.deleted_count} sesi peserta dari database${syncNote}`
        );
      }
      setDeleteTarget(null);
    } catch (err) {
      onNotify?.(
        'danger',
        err instanceof ApiError ? err.message : 'Gagal menghapus sesi peserta dari database.'
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      {/* Interactive Screen View (Hidden when Printing) */}
      <div className="space-y-5 print:hidden">
        {/* Header & Report Actions */}
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-[#0B1F3A]">Monitoring Peserta Realtime</h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Pembaruan status otomatis melalui WebSocket. Filter jurusan/kelas, buka kunci, reset ujian untuk
              remidi, atau cetak laporan monitoring resmi.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {viewMode === 'LOGGED_IN' && completedInView.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setResetReason('');
                  setResetTarget({ mode: 'BULK', sessions: completedInView });
                }}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-50 border border-blue-300 text-blue-800 hover:bg-blue-100 transition-colors inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Remidi ({completedInView.length} Selesai)
              </button>
            )}

            {viewMode === 'LOGGED_IN' && filtered.length > 0 && (
              <button
                type="button"
                onClick={() => setDeleteTarget({ mode: 'BULK', sessions: filtered })}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-red-50 border border-red-200 text-red-700 hover:bg-red-100 transition-colors inline-flex items-center gap-1.5"
                title="Hapus permanen seluruh sesi peserta yang ditampilkan dari database"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Hapus Sesi ({filtered.length})
              </button>
            )}

            <button
              type="button"
              onClick={handleExportExcel}
              disabled={exportingExcel}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 hover:border-slate-400 transition-colors inline-flex items-center gap-2 disabled:opacity-60"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
              {exportingExcel ? 'Menyiapkan Excel...' : 'Export Excel (.xlsx)'}
            </button>

            <button
              type="button"
              onClick={handleOpenPrintPreview}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0B1F3A] hover:bg-[#13315C] text-white transition-colors inline-flex items-center gap-2 shadow-xs"
            >
              <Printer className="w-4 h-4" />
              Cetak Laporan
            </button>
          </div>
        </div>

        {/* Mode Switcher: Peserta Aktif / Login vs Siswa Belum Login (Per Kelas) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => setViewMode('LOGGED_IN')}
            className={`text-left p-3.5 rounded-xl border transition-colors flex items-center justify-between gap-3 ${
              viewMode === 'LOGGED_IN'
                ? 'bg-[#0B1F3A] border-[#0B1F3A] text-white shadow-xs'
                : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50'
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                  viewMode === 'LOGGED_IN' ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-700'
                }`}
              >
                <UserCheck className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold truncate">Peserta Aktif / Sudah Login</div>
                <div
                  className={`text-xs truncate ${
                    viewMode === 'LOGGED_IN' ? 'text-blue-200' : 'text-slate-500'
                  }`}
                >
                  Pantau ujian realtime, buka kunci, &amp; reset remidi
                </div>
              </div>
            </div>
            <span
              className={`font-mono tabular-nums text-base font-extrabold shrink-0 ${
                viewMode === 'LOGGED_IN' ? 'text-white' : 'text-[#0B1F3A]'
              }`}
            >
              {snapshot.sessions.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode('NOT_LOGGED_IN')}
            className={`text-left p-3.5 rounded-xl border transition-colors flex items-center justify-between gap-3 ${
              viewMode === 'NOT_LOGGED_IN'
                ? 'bg-amber-600 border-amber-600 text-white shadow-xs'
                : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50'
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                  viewMode === 'NOT_LOGGED_IN' ? 'bg-white/20 text-white' : 'bg-amber-50 text-amber-700'
                }`}
              >
                <UserX className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold truncate">Siswa Belum Login (Berdasarkan Kelas)</div>
                <div
                  className={`text-xs truncate ${
                    viewMode === 'NOT_LOGGED_IN' ? 'text-amber-100' : 'text-slate-500'
                  }`}
                >
                  Cek daftar siswa aktif yang belum masuk ujian per kelas
                </div>
              </div>
            </div>
            <span
              className={`font-mono tabular-nums text-base font-extrabold shrink-0 ${
                viewMode === 'NOT_LOGGED_IN' ? 'text-white' : 'text-amber-700'
              }`}
            >
              {notLoggedInBase.length}
            </span>
          </button>
        </div>

        {/* Status Tabs + Filter Controls */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            {viewMode === 'LOGGED_IN' ? (
              /* Status Filter Segmented Bar */
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
                {STATUS_FILTERS.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setStatusFilter(f.key)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      statusFilter === f.key
                        ? 'bg-white text-[#0B1F3A] shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="text-xs font-semibold text-amber-900 flex items-center gap-2">
                <UserX className="w-4 h-4 text-amber-700 shrink-0" />
                <span>
                  Daftar Siswa Aktif Belum Login ({activeExamLabel}) — pilih kelas di bawah untuk menyaring cepat
                </span>
              </div>
            )}

            {/* Search Input */}
            <div className="relative w-full lg:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari nama, NIS, kelas, jurusan..."
                className="pl-9 pr-3.5 py-2 text-xs bg-white border border-slate-300 rounded-lg w-full focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>

          {/* Jurusan, Kelas, Ujian Dropdowns */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-2 border-t border-slate-100">
            <div>
              <label
                htmlFor="monitoring-jurusan-filter"
                className="block text-[11px] font-semibold text-slate-600 mb-1"
              >
                Filter Jurusan
              </label>
              <select
                id="monitoring-jurusan-filter"
                value={jurusanFilter}
                onChange={(e) => setJurusanFilter(e.target.value)}
                className="w-full px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="ALL">Semua Jurusan ({majorOptions.length})</option>
                {majorOptions.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="monitoring-kelas-filter"
                className="block text-[11px] font-semibold text-slate-600 mb-1"
              >
                Filter Kelas
              </label>
              <select
                id="monitoring-kelas-filter"
                value={kelasFilter}
                onChange={(e) => setKelasFilter(e.target.value)}
                className="w-full px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="ALL">Semua Kelas ({kelasOptions.length})</option>
                {kelasOptions.map((kls) => (
                  <option key={kls} value={kls}>
                    {kls}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="monitoring-exam-filter"
                className="block text-[11px] font-semibold text-slate-600 mb-1"
              >
                Filter Ujian
              </label>
              <select
                id="monitoring-exam-filter"
                value={examFilter}
                onChange={(e) => setExamFilter(e.target.value)}
                className="w-full px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="ALL">Semua Ujian ({snapshot.exams.length})</option>
                {snapshot.exams.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.nama_ujian}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-end">
              <button
                type="button"
                onClick={handleResetFilters}
                disabled={!hasActiveFilter}
                className="w-full px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Semua Filter
              </button>
            </div>
          </div>

          {/* Quick Class Filter Bar when viewing Siswa Belum Login */}
          {viewMode === 'NOT_LOGGED_IN' && notLoggedInByClass.length > 0 && (
            <div className="pt-2 border-t border-slate-100 space-y-1.5">
              <div className="text-[11px] font-semibold text-slate-600">
                Pilih Cepat Kelas Belum Login:
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setKelasFilter('ALL')}
                  className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                    kelasFilter === 'ALL'
                      ? 'bg-amber-600 border-amber-600 text-white'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  Semua Kelas ({notLoggedInByClass.reduce((sum, item) => sum + item.count, 0)})
                </button>
                {notLoggedInByClass.map((item) => {
                  const active = normalizeText(kelasFilter) === normalizeText(item.kelas);
                  return (
                    <button
                      key={item.kelas}
                      type="button"
                      onClick={() => setKelasFilter(item.kelas)}
                      className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors font-mono ${
                        active
                          ? 'bg-amber-600 border-amber-600 text-white'
                          : 'bg-amber-50/60 border-amber-200 text-amber-900 hover:bg-amber-100'
                      }`}
                    >
                      {item.kelas} ({item.count})
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Live Filtered Summary Bar + Page Size Selector (50, 100, 550, Semua) */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-2 border-t border-slate-100 text-xs">
            <div className="flex flex-wrap items-center gap-3 text-slate-600">
              <div className="flex items-center gap-2">
                <Filter className="w-3.5 h-3.5 text-[#1D4ED8]" />
                <span>
                  Menampilkan{' '}
                  <strong className="font-mono tabular-nums text-[#0B1F3A]">
                    {activeTotalCount === 0 ? '0' : `${pageRange.start}–${pageRange.end}`}
                  </strong>{' '}
                  dari{' '}
                  <strong className="font-mono tabular-nums text-slate-800">{activeTotalCount}</strong>{' '}
                  {viewMode === 'NOT_LOGGED_IN' ? 'siswa belum login' : 'peserta'}
                </span>
              </div>

              {/* Tampilkan Jumlah Baris: 50, 100, 550, Semua */}
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500">Tampilkan:</span>
                <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg border border-slate-200">
                  {PAGE_LIMIT_OPTIONS.map((opt) => (
                    <button
                      key={String(opt.value)}
                      type="button"
                      onClick={() => setPageLimit(opt.value)}
                      className={`px-2.5 py-1 rounded-md text-xs font-bold font-mono tabular-nums transition-colors ${
                        pageLimit === opt.value
                          ? 'bg-[#0B1F3A] text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {viewMode === 'LOGGED_IN' ? (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-medium">
                <span className="text-emerald-700">
                  Aktif: <strong className="font-mono tabular-nums">{reportStats.active}</strong>
                </span>
                <span className="text-amber-700">
                  Warning: <strong className="font-mono tabular-nums">{reportStats.warning}</strong>
                </span>
                <span className="text-red-700">
                  Terkunci: <strong className="font-mono tabular-nums">{reportStats.locked}</strong>
                </span>
                <span className="text-blue-700">
                  Selesai: <strong className="font-mono tabular-nums">{reportStats.completed}</strong>
                </span>
                <span className="text-slate-700">
                  Pelanggaran:{' '}
                  <strong className="font-mono tabular-nums">{reportStats.totalViolations}</strong>
                </span>
              </div>
            ) : (
              <div className="text-[11px] font-semibold text-amber-800">
                Kelas aktif: <span className="text-[#0B1F3A]">{activeKelasLabel}</span> · Total belum login:{' '}
                <span className="font-mono tabular-nums">{filteredNotLoggedIn.length}</span> siswa
              </div>
            )}
          </div>
        </div>

        {/* Active Mode Table */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {viewMode === 'NOT_LOGGED_IN' ? (
            paginatedNotLoggedIn.length === 0 ? (
              <div className="p-12 text-center space-y-2">
                <div className="text-sm font-medium text-slate-600">
                  {notLoggedInBase.length === 0
                    ? 'Seluruh siswa aktif sudah login pada ujian ini.'
                    : 'Tidak ada siswa belum login yang cocok dengan filter kelas/jurusan saat ini.'}
                </div>
                {hasActiveFilter && (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="text-xs font-semibold text-[#1D4ED8] hover:underline"
                  >
                    Reset semua filter
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4 w-14 text-center">No</th>
                      <th className="py-3 px-4">NIS</th>
                      <th className="py-3 px-4">Nama Siswa</th>
                      <th className="py-3 px-4">Kelas</th>
                      <th className="py-3 px-4">Jurusan</th>
                      <th className="py-3 px-4 text-right">Status Login</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {paginatedNotLoggedIn.map((st, idx) => (
                      <tr key={st.id} className="hover:bg-amber-50/40 transition-colors">
                        <td className="py-3 px-4 text-center font-mono tabular-nums text-slate-500">
                          {pageRange.start + idx}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {st.nis}
                        </td>
                        <td className="py-3 px-4 font-semibold text-slate-900">{st.nama}</td>
                        <td className="py-3 px-4 font-semibold text-[#0B1F3A] whitespace-nowrap">
                          {st.kelas}
                        </td>
                        <td className="py-3 px-4 text-slate-600">{st.jurusan || '—'}</td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <span className="font-semibold text-amber-700 inline-flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-amber-500" />
                            Belum Login
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : paginatedSessions.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <div className="text-sm font-medium text-slate-600">
                Tidak ada sesi peserta yang cocok dengan filter saat ini.
              </div>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="text-xs font-semibold text-[#1D4ED8] hover:underline"
                >
                  Tampilkan semua peserta
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4 w-12 text-center">No</th>
                    <th className="py-3 px-4">Nama &amp; NIS</th>
                    <th className="py-3 px-4">Kelas &amp; Jurusan</th>
                    <th className="py-3 px-4">Ujian / Mapel</th>
                    <th className="py-3 px-4">Waktu Mulai</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Pelanggaran</th>
                    <th className="py-3 px-4">Aktivitas Terakhir</th>
                    <th className="py-3 px-4 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {paginatedSessions.map((s, idx) => (
                    <tr
                      key={s.session_id}
                      className={`hover:bg-slate-50 transition-colors ${
                        s.status === 'LOCKED' ? 'bg-red-50/40' : ''
                      }`}
                    >
                      <td className="py-3 px-4 text-center font-mono tabular-nums text-slate-500">
                        {pageRange.start + idx}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">{s.student_nama}</div>
                        <div className="text-slate-500 font-mono mt-0.5">{s.student_nis}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-slate-900 font-semibold whitespace-nowrap">
                          {s.student_kelas}
                        </div>
                        <div className="text-slate-500 truncate max-w-[200px]">
                          {s.student_jurusan || '—'}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-slate-800 font-medium truncate max-w-[190px]">
                          {s.exam_mapel}
                        </div>
                        <div className="text-slate-500 truncate max-w-[190px]">{s.exam_nama}</div>
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatTime(s.started_at)}
                      </td>
                      <td className="py-3 px-4">
                        <SessionStatusText status={s.status} />
                        {(s.remidi_count || 0) > 0 && (
                          <div className="text-[11px] font-semibold text-blue-700 mt-0.5">
                            Remidi #{s.remidi_count}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-bold">
                        <span
                          className={
                            s.violation_count >= 3
                              ? 'text-red-700'
                              : s.violation_count > 0
                              ? 'text-amber-700'
                              : 'text-slate-600'
                          }
                        >
                          {s.violation_count}/3
                        </span>
                      </td>
                      <td className="py-3 px-4 max-w-xs">
                        <div className="text-slate-700 truncate">{s.last_activity}</div>
                        <div className="text-[11px] font-mono tabular-nums text-slate-400 mt-0.5">
                          {formatTime(s.last_activity_at)}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {s.status === 'COMPLETED' && (
                            <button
                              type="button"
                              onClick={() => {
                                setResetReason('');
                                setResetTarget({ mode: 'SINGLE', session: s });
                              }}
                              className="px-2.5 py-1.5 rounded-md text-xs font-semibold inline-flex items-center gap-1 transition-colors bg-blue-700 hover:bg-blue-800 text-white"
                              title="Reset ujian agar siswa dapat mengulangi untuk remidi"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              Reset Remidi
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onSelectSession(s.session_id)}
                            className={`px-3 py-1.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                              s.status === 'LOCKED'
                                ? 'bg-red-700 hover:bg-red-800 text-white'
                                : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                            }`}
                          >
                            {s.status === 'LOCKED' && <Unlock className="w-3.5 h-3.5" />}
                            {s.status === 'LOCKED' ? 'Buka Kunci' : 'Detail'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget({ mode: 'SINGLE', session: s })}
                            className="p-1.5 rounded-md text-slate-400 hover:text-red-700 hover:bg-red-50 border border-transparent hover:border-red-200 transition-colors"
                            title="Hapus sesi peserta ini dari database"
                            aria-label={`Hapus sesi ${s.student_nama}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination Footer (shown when multiple pages exist) */}
          {totalPages > 1 && (
            <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="text-slate-600 font-mono tabular-nums">
                Halaman <strong className="text-[#0B1F3A]">{safeCurrentPage}</strong> dari{' '}
                <strong className="text-[#0B1F3A]">{totalPages}</strong> ({activeTotalCount} total data)
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={safeCurrentPage <= 1}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-45 disabled:cursor-not-allowed font-semibold inline-flex items-center gap-1 transition-colors"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Sebelumnya
                </button>
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safeCurrentPage >= totalPages}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-45 disabled:cursor-not-allowed font-semibold inline-flex items-center gap-1 transition-colors"
                >
                  Berikutnya
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Print Preview Modal (Hidden when Printing so only the clean print sheet prints) */}
      {previewOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/65 flex items-center justify-center p-3 sm:p-6 print:hidden"
          role="dialog"
          aria-modal="true"
          aria-labelledby="print-preview-title"
        >
          <div className="bg-slate-100 rounded-xl shadow-2xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden">
            {/* Modal Top Bar */}
            <div className="bg-[#0B1F3A] text-white px-5 py-3.5 flex items-center justify-between gap-4 shrink-0">
              <div>
                <h2 id="print-preview-title" className="text-sm font-bold">
                  Pratinjau & Cetak Laporan Monitoring Peserta
                </h2>
                <p className="text-[11px] text-blue-200 mt-0.5">
                  Format resmi A4 Landscape sesuai filter aktif ({filtered.length} peserta). Gunakan
                  &ldquo;Simpan sebagai PDF&rdquo; pada dialog cetak bila ingin menyimpan berkas PDF.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewOpen(false)}
                className="p-1.5 rounded-lg text-blue-200 hover:text-white hover:bg-white/10"
                aria-label="Tutup pratinjau cetak"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Optional Report Metadata Inputs */}
            <div className="bg-white border-b border-slate-200 px-5 py-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-end shrink-0">
              <div>
                <label
                  htmlFor="report-room-note"
                  className="block text-[11px] font-semibold text-slate-600 mb-1"
                >
                  Ruang Ujian / Keterangan (Opsional)
                </label>
                <input
                  id="report-room-note"
                  type="text"
                  value={roomNote}
                  onChange={(e) => setRoomNote(e.target.value)}
                  placeholder="Contoh: Lab Komputer 1 — Sesi 1"
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label
                  htmlFor="report-committee-head"
                  className="block text-[11px] font-semibold text-slate-600 mb-1"
                >
                  Nama Ketua Panitia (Opsional)
                </label>
                <input
                  id="report-committee-head"
                  type="text"
                  value={headOfCommittee}
                  onChange={(e) => setHeadOfCommittee(e.target.value)}
                  placeholder="Kosongkan untuk garis tanda tangan manual"
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={handleExportExcel}
                  disabled={exportingExcel}
                  className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
                  Excel (.xlsx)
                </button>
                <button
                  type="button"
                  onClick={handleExecutePrint}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#1D4ED8] hover:bg-blue-800 text-white inline-flex items-center gap-1.5 shadow-xs"
                >
                  <Printer className="w-4 h-4" />
                  Cetak / Simpan PDF
                </button>
              </div>
            </div>

            {/* Scrollable Printable Sheet Preview */}
            <div className="flex-1 overflow-auto p-4 sm:p-6">
              <div className="bg-white border border-slate-300 shadow-sm rounded-lg p-6 sm:p-8 min-w-[760px]">
                <MonitoringReportDocument
                  mode={viewMode}
                  rows={filtered}
                  notLoggedInRows={filteredNotLoggedIn}
                  stats={reportStats}
                  jurusanLabel={activeJurusanLabel}
                  kelasLabel={activeKelasLabel}
                  examLabel={activeExamLabel}
                  statusLabel={activeStatusLabel}
                  searchQuery={search}
                  roomNote={roomNote}
                  headOfCommittee={headOfCommittee}
                  printedAt={printedAt}
                  currentUser={currentUser}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reset Ujian (Remidi) Confirmation Modal */}
      {resetTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4 print:hidden"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-remidi-modal-title"
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full shadow-2xl overflow-hidden">
            <div className="bg-[#0B1F3A] text-white px-5 py-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <RotateCcw className="w-4 h-4 text-blue-300 shrink-0" />
                <h2 id="reset-remidi-modal-title" className="text-sm font-bold">
                  {resetTarget.mode === 'SINGLE'
                    ? 'Reset Ujian Siswa (Remidi)'
                    : `Reset Ujian Massal (${resetTarget.sessions.length} Peserta)`}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                disabled={resetting}
                className="p-1 rounded-lg text-blue-200 hover:text-white hover:bg-white/10 transition-colors"
                aria-label="Tutup dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-700">
              {resetTarget.mode === 'SINGLE' ? (
                <div className="p-3.5 rounded-lg bg-blue-50/70 border border-blue-200 space-y-1">
                  <div className="font-bold text-slate-900 text-sm">
                    {resetTarget.session.student_nama}{' '}
                    <span className="font-mono text-xs font-normal text-slate-600">
                      ({resetTarget.session.student_nis})
                    </span>
                  </div>
                  <div className="text-slate-600">
                    {resetTarget.session.student_kelas} · {resetTarget.session.exam_nama}
                  </div>
                </div>
              ) : (
                <div className="p-3.5 rounded-lg bg-blue-50/70 border border-blue-200 space-y-1.5">
                  <div className="font-bold text-slate-900">
                    Mereset {resetTarget.sessions.length} peserta berstatus Selesai
                  </div>
                  <div className="text-slate-600">
                    Filter aktif: <strong>{activeJurusanLabel}</strong> · <strong>{activeKelasLabel}</strong> ·{' '}
                    <strong>{activeExamLabel}</strong>
                  </div>
                </div>
              )}

              <p className="leading-relaxed text-slate-600">
                Status ujian akan dikembalikan ke <strong>Belum Mulai</strong> dan hitungan pelanggaran direset ke{' '}
                <strong>0/3</strong> sehingga siswa dapat masuk kembali dan mengulangi ujian untuk{' '}
                <strong>Remidi</strong>.
              </p>

              <div>
                <label
                  htmlFor="monitoring-reset-reason"
                  className="block text-[11px] font-semibold text-slate-700 mb-1"
                >
                  Catatan Remidi / Alasan Reset (Opsional)
                </label>
                <input
                  id="monitoring-reset-reason"
                  type="text"
                  value={resetReason}
                  onChange={(e) => setResetReason(e.target.value)}
                  placeholder="Contoh: Remidi Perbaikan Nilai / Ujian Ulang"
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  disabled={resetting}
                  className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 font-semibold transition-colors"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleConfirmReset}
                  disabled={resetting}
                  className="min-h-[40px] px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-bold transition-colors inline-flex items-center gap-1.5"
                >
                  <RotateCcw className={`w-3.5 h-3.5 ${resetting ? 'animate-spin' : ''}`} />
                  {resetting ? 'Mereset...' : 'Ya, Reset untuk Remidi'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Permanent Delete Exam Session Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4 print:hidden"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-session-modal-title"
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full shadow-2xl overflow-hidden">
            <div className="bg-red-700 text-white px-5 py-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Trash2 className="w-4 h-4 text-red-100 shrink-0" />
                <h2 id="delete-session-modal-title" className="text-sm font-bold">
                  {deleteTarget.mode === 'SINGLE'
                    ? 'Hapus Sesi Ujian dari Database'
                    : `Hapus Permanen ${deleteTarget.sessions.length} Sesi Peserta`}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
                className="p-1 rounded-lg text-red-100 hover:text-white hover:bg-white/10 transition-colors"
                aria-label="Tutup dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-700">
              {deleteTarget.mode === 'SINGLE' ? (
                <div className="p-3.5 rounded-lg bg-red-50/70 border border-red-200 space-y-1">
                  <div className="font-bold text-slate-900 text-sm">
                    {deleteTarget.session.student_nama}{' '}
                    <span className="font-mono text-xs font-normal text-slate-600">
                      ({deleteTarget.session.student_nis})
                    </span>
                  </div>
                  <div className="text-slate-600">
                    {deleteTarget.session.student_kelas} · {deleteTarget.session.exam_nama}
                  </div>
                </div>
              ) : (
                <div className="p-3.5 rounded-lg bg-red-50/70 border border-red-200 space-y-1.5">
                  <div className="font-bold text-red-900">
                    Menghapus {deleteTarget.sessions.length} rekaman sesi ujian sesuai filter aktif
                  </div>
                  <div className="text-slate-600">
                    Filter: <strong>{activeJurusanLabel}</strong> · <strong>{activeKelasLabel}</strong> ·{' '}
                    <strong>{activeExamLabel}</strong> · <strong>{activeStatusLabel}</strong>
                  </div>
                </div>
              )}

              <p className="leading-relaxed text-slate-600">
                Data sesi ujian beserta seluruh log pelanggaran terkait akan{' '}
                <strong className="text-red-700">dihapus permanen dari database lokal dan Google Sheet</strong>.
                Siswa akan kembali berstatus <strong>Belum Login</strong> dan tidak dapat dibatalkan.
              </p>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  disabled={deleting}
                  className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 font-semibold transition-colors"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDelete}
                  disabled={deleting}
                  className="min-h-[40px] px-4 py-2 rounded-lg bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white font-bold transition-colors inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {deleting ? 'Menghapus dari DB...' : 'Ya, Hapus Permanen'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Dedicated Print-Only Official Document (Used by window.print() and Ctrl+P) */}
      <div className="hidden print:block">
        <MonitoringReportDocument
          mode={viewMode}
          rows={filtered}
          notLoggedInRows={filteredNotLoggedIn}
          stats={reportStats}
          jurusanLabel={activeJurusanLabel}
          kelasLabel={activeKelasLabel}
          examLabel={activeExamLabel}
          statusLabel={activeStatusLabel}
          searchQuery={search}
          roomNote={roomNote}
          headOfCommittee={headOfCommittee}
          printedAt={printedAt}
          currentUser={currentUser}
        />
      </div>
    </>
  );
}
