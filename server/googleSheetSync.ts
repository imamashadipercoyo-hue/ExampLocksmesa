import crypto from 'crypto';
import type { Exam, Student } from '../src/types.ts';
import { hashPassword, store, validateGoogleFormUrl } from './store.ts';

/**
 * Strict SSRF protection: Only allow official Google Apps Script HTTPS Web App endpoints.
 */
export function validateAppsScriptUrl(rawUrl: string): { valid: boolean; normalized: string; error?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: true, normalized: '' };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return { valid: false, normalized: '', error: 'URL Google Apps Script wajib menggunakan HTTPS.' };
    }
    const host = parsed.hostname.toLowerCase();
    const allowed = host === 'script.google.com' || host === 'script.googleusercontent.com';
    if (!allowed) {
      return {
        valid: false,
        normalized: '',
        error: 'Hanya URL resmi Google Apps Script (https://script.google.com/...) yang diizinkan.',
      };
    }
    return { valid: true, normalized: parsed.toString() };
  } catch {
    return { valid: false, normalized: '', error: 'Format URL Google Apps Script tidak valid.' };
  }
}

export class GoogleSheetSyncService {
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private pushDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private isSyncing = false;
  private pendingFullPush: string | null = null;
  private onAfterSync?: () => void;

  public start(onAfterSync: () => void) {
    this.onAfterSync = onAfterSync;
    this.rescheduleInterval();
    store.onMutation(() => {
      const cfg = store.getState().sheet_sync;
      if (cfg.web_app_url && cfg.auto_sync_enabled && cfg.auto_push_on_change) {
        if (this.pushDebounceTimer) clearTimeout(this.pushDebounceTimer);
        this.pushDebounceTimer = setTimeout(() => {
          this.pushDebounceTimer = null;
          void this.pushAll('Auto-Sync (Perubahan Data)');
        }, 1000);
      }
    });
  }

  public rescheduleInterval() {
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
    const cfg = store.getState().sheet_sync;
    if (cfg.web_app_url && cfg.auto_sync_enabled && cfg.auto_sync_interval_sec >= 15) {
      this.intervalTimer = setInterval(() => {
        void this.syncBidirectional('Auto-Sync Terjadwal');
      }, cfg.auto_sync_interval_sec * 1000);
    }
  }

  private buildStaffSheetRows() {
    return store.getState().staff_users.map((u) => ({
      id: u.id,
      username: u.username,
      full_name: u.full_name,
      role: u.role,
      assigned_classes: u.assigned_classes.join(', '),
      active: u.active ? 'AKTIF' : 'NONAKTIF',
      password: '[TERENKRIPSI]',
      password_hash: u.password_hash,
      created_at: u.created_at,
    }));
  }

  private async waitForIdle(maxWaitMs = 10000): Promise<boolean> {
    const start = Date.now();
    while (this.isSyncing && Date.now() - start < maxWaitMs) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return !this.isSyncing;
  }

  /**
   * Immediately flushes all 9 tables to Google Sheets (used on deletes & critical updates
   * so deletions are persisted in both local DB and Google Sheets without delay).
   */
  public async pushNow(
    triggeredBy: string
  ): Promise<{ ok: boolean; configured: boolean; message: string; records: number }> {
    const cfg = store.getState().sheet_sync;
    if (!cfg.web_app_url) {
      return {
        ok: false,
        configured: false,
        message: 'URL Google Apps Script belum dikonfigurasi.',
        records: 0,
      };
    }
    if (this.pushDebounceTimer) {
      clearTimeout(this.pushDebounceTimer);
      this.pushDebounceTimer = null;
    }
    const idle = await this.waitForIdle(15000);
    if (!idle) {
      this.pendingFullPush = triggeredBy;
      return {
        ok: false,
        configured: true,
        message: 'Sinkronisasi lain sedang berjalan; penghapusan dijadwalkan ulang otomatis.',
        records: 0,
      };
    }
    const result = await this.pushAll(triggeredBy);
    return { ...result, configured: true };
  }

  public async syncBidirectional(triggeredBy: string) {
    // CRITICAL: If local database has unpushed updates or deletions, ALWAYS push first
    // so Google Sheets never resurrects deleted rows or overwrites fresh local changes.
    if (store.hasPendingPush()) {
      const pushed = await this.pushAll(`${triggeredBy} (Push Perubahan Lokal)`);
      if (!pushed.ok) {
        // Abort pull while deletions/updates are still unpushed so nothing gets resurrected
        return;
      }
    }
    await this.pullMasterData(triggeredBy);
    await this.pushAll(triggeredBy);
  }

  /**
   * Immediately persists staff_users (+ audit_logs) directly to Google Sheet
   * whenever an Admin creates, updates, changes password, toggles, or deletes a staff account.
   */
  public async pushStaffUsers(
    triggeredBy: string
  ): Promise<{ ok: boolean; configured: boolean; message: string; records: number }> {
    const state = store.getState();
    const cfg = state.sheet_sync;
    if (!cfg.web_app_url) {
      return {
        ok: false,
        configured: false,
        message: 'URL Google Apps Script belum dikonfigurasi.',
        records: 0,
      };
    }
    const check = validateAppsScriptUrl(cfg.web_app_url);
    if (!check.valid) {
      return {
        ok: false,
        configured: true,
        message: check.error || 'URL Apps Script tidak valid.',
        records: 0,
      };
    }

    const idle = await this.waitForIdle(10000);
    if (!idle) {
      this.pendingFullPush = triggeredBy;
      return {
        ok: false,
        configured: true,
        message: 'Sinkronisasi lain sedang berlangsung; pembaruan akun dijadwalkan ulang.',
        records: 0,
      };
    }

    this.isSyncing = true;
    const nowIso = new Date().toISOString();
    try {
      const staffRows = this.buildStaffSheetRows();
      const payload = {
        action: 'push',
        secret: cfg.sync_secret || '',
        data: {
          staff_users: staffRows,
          audit_logs: state.audit_logs.slice(0, 200),
        },
      };

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);

      const response = await fetch(check.normalized, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'follow',
        signal: controller.signal,
      });
      clearTimeout(timeout);

      const text = await response.text();
      let parsed: { ok?: boolean; error?: string; counts?: Record<string, number> } = {};
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('Respons Apps Script bukan JSON valid. Pastikan Web App di-deploy dengan akses Anyone.');
      }

      if (!response.ok || parsed.ok === false) {
        throw new Error(parsed.error || `HTTP ${response.status}`);
      }

      if (parsed.counts && typeof parsed.counts.staff_users !== 'number') {
        throw new Error(
          'Apps Script yang terpasang di Google Sheet masih versi lama (belum mendukung tab staff_users). Salin ulang Code.gs terbaru di menu Google Sheet & Script lalu Deploy ulang sebagai New version.'
        );
      }

      cfg.last_sync_at = nowIso;
      cfg.last_sync_status = 'SUCCESS';
      cfg.last_sync_message = `Berhasil menyimpan ${staffRows.length} akun Pengawas & Admin ke tab staff_users Google Sheet.`;
      cfg.history.unshift({
        id: `syn-${crypto.randomUUID().slice(0, 8)}`,
        direction: 'PUSH',
        status: 'SUCCESS',
        message: cfg.last_sync_message,
        records_affected: staffRows.length,
        triggered_by: triggeredBy,
        created_at: nowIso,
      });
      cfg.history = cfg.history.slice(0, 30);

      store.save(false);
      this.onAfterSync?.();

      return { ok: true, configured: true, message: cfg.last_sync_message, records: staffRows.length };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Gagal menghubungi Google Apps Script.';
      cfg.last_sync_at = nowIso;
      cfg.last_sync_status = 'ERROR';
      cfg.last_sync_message = `Gagal simpan akun ke Google Sheet: ${errMsg}`;
      cfg.history.unshift({
        id: `syn-${crypto.randomUUID().slice(0, 8)}`,
        direction: 'PUSH',
        status: 'ERROR',
        message: cfg.last_sync_message,
        records_affected: 0,
        triggered_by: triggeredBy,
        created_at: nowIso,
      });
      cfg.history = cfg.history.slice(0, 30);
      store.save(false);
      this.onAfterSync?.();
      return { ok: false, configured: true, message: errMsg, records: 0 };
    } finally {
      this.isSyncing = false;
      if (this.pendingFullPush) {
        const nextTrigger = this.pendingFullPush;
        this.pendingFullPush = null;
        void this.pushAll(nextTrigger);
      }
    }
  }

  public async pushAll(triggeredBy: string): Promise<{ ok: boolean; message: string; records: number }> {
    const state = store.getState();
    const cfg = state.sheet_sync;
    if (!cfg.web_app_url) {
      return { ok: false, message: 'URL Google Apps Script belum dikonfigurasi.', records: 0 };
    }
    const check = validateAppsScriptUrl(cfg.web_app_url);
    if (!check.valid) {
      return { ok: false, message: check.error || 'URL tidak valid.', records: 0 };
    }
    if (this.isSyncing) {
      this.pendingFullPush = triggeredBy;
      return { ok: false, message: 'Proses sinkronisasi lain sedang berjalan; dijadwalkan ulang otomatis.', records: 0 };
    }

    this.isSyncing = true;
    const nowIso = new Date().toISOString();
    try {
      const sanitizedStaffUsers = this.buildStaffSheetRows();
      const studentMap = new Map(state.students.map((s) => [s.id, s]));
      const examMap = new Map(state.exams.map((e) => [e.id, e]));
      const enrichedExamSessions = state.exam_sessions.map((s) => {
        const stu = studentMap.get(s.student_id);
        const exm = examMap.get(s.exam_id);
        return {
          ...s,
          student_nis: stu?.nis || '',
          student_nama: stu?.nama || '',
          student_kelas: stu?.kelas || '',
          exam_nama: exm?.nama_ujian || '',
          remidi_count: s.remidi_count || 0,
        };
      });

      const payload = {
        action: 'push',
        secret: cfg.sync_secret || '',
        data: {
          staff_users: sanitizedStaffUsers,
          majors: state.majors,
          students: state.students,
          exams: state.exams,
          exam_sessions: enrichedExamSessions,
          tokens: state.tokens,
          violations: state.violations,
          activity_logs: state.activity_logs.slice(0, 200),
          audit_logs: state.audit_logs.slice(0, 200),
        },
      };

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);

      const response = await fetch(check.normalized, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'follow',
        signal: controller.signal,
      });
      clearTimeout(timeout);

      const text = await response.text();
      let parsed: { ok?: boolean; error?: string; counts?: Record<string, number> } = {};
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('Respons Apps Script bukan JSON valid. Pastikan Web App di-deploy dengan akses Anyone.');
      }

      if (!response.ok || parsed.ok === false) {
        throw new Error(parsed.error || `HTTP ${response.status}`);
      }

      const missingStaffTab = parsed.counts && typeof parsed.counts.staff_users !== 'number';
      if (missingStaffTab) {
        throw new Error(
          'Apps Script di Google Sheet masih versi lama (belum ada tab staff_users & majors). Salin ulang Code.gs terbaru di menu Google Sheet & Script lalu pilih Deploy -> Manage deployments -> Edit -> New version.'
        );
      }

      const totalRecords =
        state.staff_users.length +
        state.majors.length +
        state.students.length +
        state.exams.length +
        state.exam_sessions.length +
        state.tokens.length +
        state.violations.length;

      cfg.last_sync_at = nowIso;
      cfg.last_sync_status = 'SUCCESS';
      cfg.last_sync_message = `Berhasil mengirim ${totalRecords} baris data ke Google Sheet.`;
      cfg.history.unshift({
        id: `syn-${crypto.randomUUID().slice(0, 8)}`,
        direction: 'PUSH',
        status: 'SUCCESS',
        message: cfg.last_sync_message,
        records_affected: totalRecords,
        triggered_by: triggeredBy,
        created_at: nowIso,
      });
      cfg.history = cfg.history.slice(0, 30);

      store.addAudit('sheet_sync_push', triggeredBy, 'ADMIN', null, cfg.last_sync_message, {
        records: totalRecords,
      });
      // Only clear pending push & deletion tombstones after Google Sheets confirms the write
      if (!this.pendingFullPush) {
        store.clearPendingSyncState();
      } else {
        store.save(false);
      }
      this.onAfterSync?.();

      return { ok: true, message: cfg.last_sync_message, records: totalRecords };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Gagal menghubungi Google Apps Script.';
      cfg.last_sync_at = nowIso;
      cfg.last_sync_status = 'ERROR';
      cfg.last_sync_message = errMsg;
      cfg.history.unshift({
        id: `syn-${crypto.randomUUID().slice(0, 8)}`,
        direction: 'PUSH',
        status: 'ERROR',
        message: errMsg,
        records_affected: 0,
        triggered_by: triggeredBy,
        created_at: nowIso,
      });
      cfg.history = cfg.history.slice(0, 30);
      store.save(false);
      this.onAfterSync?.();
      return { ok: false, message: errMsg, records: 0 };
    } finally {
      this.isSyncing = false;
      if (this.pendingFullPush) {
        const nextTrigger = this.pendingFullPush;
        this.pendingFullPush = null;
        void this.pushAll(nextTrigger);
      }
    }
  }

  public async pullMasterData(triggeredBy: string): Promise<{ ok: boolean; message: string; records: number }> {
    const state = store.getState();
    const cfg = state.sheet_sync;
    if (!cfg.web_app_url) {
      return { ok: false, message: 'URL Google Apps Script belum dikonfigurasi.', records: 0 };
    }
    const check = validateAppsScriptUrl(cfg.web_app_url);
    if (!check.valid) {
      return { ok: false, message: check.error || 'URL tidak valid.', records: 0 };
    }
    if (this.isSyncing) {
      return { ok: false, message: 'Proses sinkronisasi lain sedang berjalan.', records: 0 };
    }

    this.isSyncing = true;
    const nowIso = new Date().toISOString();
    try {
      const targetUrl = new URL(check.normalized);
      targetUrl.searchParams.set('action', 'pull');
      if (cfg.sync_secret) {
        targetUrl.searchParams.set('secret', cfg.sync_secret);
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);

      const response = await fetch(targetUrl.toString(), {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
      });
      clearTimeout(timeout);

      const text = await response.text();
      let parsed: {
        ok?: boolean;
        error?: string;
        data?: {
          staff_users?: Array<Record<string, unknown>>;
          majors?: Array<Record<string, unknown>>;
          students?: Array<Record<string, unknown>>;
          exams?: Array<Record<string, unknown>>;
        };
      } = {};
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('Respons Apps Script bukan JSON valid. Periksa izin akses Web App.');
      }

      if (!response.ok || parsed.ok === false) {
        throw new Error(parsed.error || `HTTP ${response.status}`);
      }

      let mergedCount = 0;
      const incomingMajors = parsed.data?.majors || [];
      for (const row of incomingMajors) {
        const kode = String(row.kode ?? '').trim().toUpperCase();
        const namaJurusan = String(row.nama_jurusan ?? '').trim();
        const rowId = String(row.id ?? '').trim();
        if (!kode || !namaJurusan) continue;
        if (
          (rowId && store.isPendingDeletion('majors', rowId)) ||
          store.isPendingDeletion('majors', kode)
        ) {
          continue;
        }
        const rawStatus = String(row.status ?? 'AKTIF').trim().toUpperCase();
        const status: Student['status'] = rawStatus === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF';

        const existing = state.majors.find((m) => m.kode.toUpperCase() === kode);
        if (existing) {
          existing.nama_jurusan = namaJurusan;
          existing.status = status;
          existing.updated_at = nowIso;
        } else {
          state.majors.push({
            id: String(row.id || `maj-${crypto.randomUUID().slice(0, 8)}`),
            kode,
            nama_jurusan: namaJurusan,
            status,
            updated_at: nowIso,
          });
        }
        mergedCount++;
      }

      const incomingStudents = parsed.data?.students || [];
      for (const row of incomingStudents) {
        const nis = String(row.nis ?? '').trim();
        const nama = String(row.nama ?? '').trim();
        const rowId = String(row.id ?? '').trim();
        if (!nis || !nama) continue;
        if (
          (rowId && store.isPendingDeletion('students', rowId)) ||
          store.isPendingDeletion('students', nis)
        ) {
          continue;
        }

        const kelas = String(row.kelas ?? 'XII').trim();
        const jurusan = String(row.jurusan ?? '-').trim();
        const rawStatus = String(row.status ?? 'AKTIF').toUpperCase();
        const status: Student['status'] = rawStatus === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF';

        const existing = state.students.find((s) => s.nis === nis);
        if (existing) {
          existing.nama = nama;
          existing.kelas = kelas;
          existing.jurusan = jurusan;
          existing.status = status;
          existing.updated_at = nowIso;
        } else {
          state.students.push({
            id: String(row.id || `stu-${crypto.randomUUID().slice(0, 8)}`),
            nis,
            nama,
            kelas,
            jurusan,
            status,
            updated_at: nowIso,
          });
        }
        mergedCount++;
      }

      const incomingExams = parsed.data?.exams || [];
      for (const row of incomingExams) {
        const namaUjian = String(row.nama_ujian ?? '').trim();
        const rawFormUrl = String(row.google_form_url ?? '').trim();
        if (!namaUjian || !rawFormUrl) continue;
        const urlCheck = validateGoogleFormUrl(rawFormUrl);
        if (!urlCheck.valid) continue;

        const id = String(row.id || '').trim();
        if (id && store.isPendingDeletion('exams', id)) continue;
        const existing = id
          ? state.exams.find((e) => e.id === id)
          : state.exams.find((e) => e.nama_ujian === namaUjian);

        const rawStatus = String(row.status ?? 'TERJADWAL').toUpperCase();
        const status: Exam['status'] =
          rawStatus === 'AKTIF' || rawStatus === 'DRAFT' || rawStatus === 'SELESAI'
            ? rawStatus
            : 'TERJADWAL';

        const examData = {
          nama_ujian: namaUjian,
          mata_pelajaran: String(row.mata_pelajaran ?? '-').trim(),
          kelas: String(row.kelas ?? 'SEMUA').trim(),
          tanggal: String(row.tanggal ?? nowIso.slice(0, 10)).slice(0, 10),
          jam_mulai: String(row.jam_mulai ?? '07:30').trim(),
          jam_selesai: String(row.jam_selesai ?? '09:30').trim(),
          durasi: Math.max(10, Number(row.durasi) || 90),
          google_form_url: urlCheck.normalized,
          status,
          updated_at: nowIso,
        };

        if (existing) {
          Object.assign(existing, examData);
        } else {
          state.exams.push({
            id: id || `exm-${crypto.randomUUID().slice(0, 8)}`,
            ...examData,
            created_at: nowIso,
          });
        }
        mergedCount++;
      }

      const scryptHashPattern = /^[a-f0-9]{32}:[a-f0-9]{128}$/i;
      let ingestedPlaintextStaffPassword = false;
      const incomingStaff = parsed.data?.staff_users || [];
      for (const row of incomingStaff) {
        const username = String(row.username ?? '').trim().toLowerCase();
        const fullName = String(row.full_name ?? row.nama_lengkap ?? row.nama ?? '').trim();
        const rowId = String(row.id ?? '').trim();
        if (!username || !fullName || !/^[a-z0-9._-]{3,40}$/.test(username)) continue;
        if (
          (rowId && store.isPendingDeletion('staff_users', rowId)) ||
          store.isPendingDeletion('staff_users', username)
        ) {
          continue;
        }

        const rawRole = String(row.role ?? row.peran ?? 'PENGAWAS').trim().toUpperCase();
        const role: 'ADMIN' | 'PENGAWAS' = rawRole === 'ADMIN' ? 'ADMIN' : 'PENGAWAS';

        const rawClasses = String(row.assigned_classes ?? row.kelas ?? '').trim();
        const assignedClasses = rawClasses
          ? rawClasses
              .split(',')
              .map((c) => c.trim())
              .filter(Boolean)
          : [];

        const rawActive = String(row.active ?? row.status ?? 'AKTIF').trim().toUpperCase();
        const active =
          rawActive !== 'FALSE' && rawActive !== 'NONAKTIF' && rawActive !== '0' && rawActive !== 'TIDAK';

        const rawPassword = String(row.password ?? row.sandi ?? row.kata_sandi ?? '').trim();
        const hasNewPassword =
          rawPassword.length >= 6 &&
          rawPassword !== '[TERENKRIPSI]' &&
          rawPassword.toUpperCase() !== '[ENCRYPTED]';

        const rawHash = String(row.password_hash ?? '').trim();
        const hasValidHash = scryptHashPattern.test(rawHash);

        const existing = state.staff_users.find((u) => u.username.toLowerCase() === username);
        if (existing) {
          // Never deactivate the last remaining active ADMIN
          const otherActiveAdmins = state.staff_users.filter(
            (u) => u.id !== existing.id && u.role === 'ADMIN' && u.active
          ).length;
          existing.full_name = fullName;
          if (role === 'ADMIN' || otherActiveAdmins > 0) {
            existing.role = role;
          }
          if (active || existing.role !== 'ADMIN' || otherActiveAdmins > 0) {
            existing.active = active;
          }
          existing.assigned_classes = assignedClasses;
          if (hasNewPassword) {
            existing.password_hash = hashPassword(rawPassword);
            ingestedPlaintextStaffPassword = true;
          } else if (hasValidHash && existing.password_hash !== rawHash) {
            existing.password_hash = rawHash;
          }
          mergedCount++;
        } else if (hasNewPassword || hasValidHash) {
          // Create new staff accounts from Sheet using either plaintext initial password or valid scrypt hash
          state.staff_users.push({
            id: String(row.id || `stf-${crypto.randomUUID().slice(0, 8)}`),
            username,
            full_name: fullName,
            role,
            assigned_classes: assignedClasses,
            active,
            password_hash: hasNewPassword ? hashPassword(rawPassword) : rawHash,
            created_at: String(row.created_at || nowIso),
          });
          state.initialized_auth = true;
          if (hasNewPassword) {
            ingestedPlaintextStaffPassword = true;
          }
          mergedCount++;
        }
      }

      cfg.last_sync_at = nowIso;
      cfg.last_sync_status = 'SUCCESS';
      cfg.last_sync_message = `Berhasil menarik ${mergedCount} data Master Jurusan, Siswa, Ujian & Akun Staff dari Google Sheet.`;
      cfg.history.unshift({
        id: `syn-${crypto.randomUUID().slice(0, 8)}`,
        direction: 'PULL',
        status: 'SUCCESS',
        message: cfg.last_sync_message,
        records_affected: mergedCount,
        triggered_by: triggeredBy,
        created_at: nowIso,
      });
      cfg.history = cfg.history.slice(0, 30);

      store.addAudit('sheet_sync_pull', triggeredBy, 'ADMIN', null, cfg.last_sync_message, {
        records: mergedCount,
      });
      store.save(false);
      this.onAfterSync?.();

      // Immediately replace any plaintext password typed in Google Sheet with [TERENKRIPSI] + password_hash
      if (ingestedPlaintextStaffPassword) {
        this.isSyncing = false;
        await this.pushStaffUsers(`${triggeredBy} (Enkripsi & Masking Sandi Staff)`);
      }

      return { ok: true, message: cfg.last_sync_message, records: mergedCount };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Gagal menarik data dari Google Sheet.';
      cfg.last_sync_at = nowIso;
      cfg.last_sync_status = 'ERROR';
      cfg.last_sync_message = errMsg;
      cfg.history.unshift({
        id: `syn-${crypto.randomUUID().slice(0, 8)}`,
        direction: 'PULL',
        status: 'ERROR',
        message: errMsg,
        records_affected: 0,
        triggered_by: triggeredBy,
        created_at: nowIso,
      });
      cfg.history = cfg.history.slice(0, 30);
      store.save(false);
      this.onAfterSync?.();
      return { ok: false, message: errMsg, records: 0 };
    } finally {
      this.isSyncing = false;
      if (this.pendingFullPush) {
        const nextTrigger = this.pendingFullPush;
        this.pendingFullPush = null;
        void this.pushAll(nextTrigger);
      }
    }
  }
}

export const sheetSyncService = new GoogleSheetSyncService();
