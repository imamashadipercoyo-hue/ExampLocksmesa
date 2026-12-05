import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  EyeOff,
  Info,
  Lock,
  LogOut,
  Maximize,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { ApiError, apiRequest, getGoogleFormEmbedUrl } from '../lib/api';
import type {
  Exam,
  ExamSession,
  Student,
  StudentSessionPayload,
  ViolationResponse,
  ViolationType,
} from '../types';
import { BrandMark } from './BrandMark';

interface PublicExamItem {
  id: string;
  nama_ujian: string;
  mata_pelajaran: string;
  kelas: string;
  tanggal: string;
  jam_mulai: string;
  jam_selesai: string;
  durasi: number;
  status: string;
}

interface StudentPortalProps {
  onOpenStaffLogin: () => void;
  onNotify: (severity: 'success' | 'info' | 'warning' | 'danger', message: string) => void;
}

type PortalStage = 'GATE' | 'INSTRUCTIONS' | 'ACTIVE_EXAM' | 'LOCKED' | 'COMPLETED';

type FullscreenDoc = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type FullscreenEl = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

type WakeLockSentinelLike = {
  release: () => Promise<void>;
};

function isDocumentFullscreen(): boolean {
  const doc = document as FullscreenDoc;
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

async function requestDeviceFullscreen(): Promise<boolean> {
  const el = document.documentElement as FullscreenEl;
  if (el.requestFullscreen) {
    await el.requestFullscreen();
    return true;
  }
  if (el.webkitRequestFullscreen) {
    await el.webkitRequestFullscreen();
    return true;
  }
  return false;
}

async function exitDeviceFullscreen(): Promise<void> {
  const doc = document as FullscreenDoc;
  try {
    if (doc.fullscreenElement && doc.exitFullscreen) {
      await doc.exitFullscreen();
    } else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) {
      await doc.webkitExitFullscreen();
    }
  } catch {
    // Ignore browser rejection
  }
}

function overwriteClipboardForAntiScreenshot() {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard
        .writeText('UJIAN LOCK SMESA — Tangkapan layar dan penyalinan soal dilarang selama ujian.')
        .catch(() => {});
    }
  } catch {
    // Clipboard permission may be restricted
  }
}

function triggerWarningFeedback(level: 1 | 2 | 3) {
  try {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(level === 3 ? [350, 120, 350, 120, 450] : [220, 100, 220]);
    }
  } catch {
    // Ignore unsupported vibration
  }

  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = level === 3 ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(level === 3 ? 520 : level === 2 ? 660 : 780, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (level === 3 ? 0.55 : 0.32));
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (level === 3 ? 0.56 : 0.33));
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 700);
  } catch {
    // Ignore autoplay restriction
  }
}

export function StudentPortal({ onOpenStaffLogin, onNotify }: StudentPortalProps) {
  const [stage, setStage] = useState<PortalStage>('GATE');
  const [showGuide, setShowGuide] = useState(false);

  // Public exam schedule list (ZERO Google Form URLs)
  const [publicExams, setPublicExams] = useState<PublicExamItem[]>([]);
  const [selectedExamId, setSelectedExamId] = useState('');
  const [nis, setNis] = useState('');
  const [tokenCode, setTokenCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Authenticated student session (Bearer token strictly in React memory — NEVER localStorage)
  const [bearerToken, setBearerToken] = useState<string | null>(null);
  const [session, setSession] = useState<ExamSession | null>(null);
  const [student, setStudent] = useState<Student | null>(null);
  const [exam, setExam] = useState<Exam | null>(null);

  // Lock, Anti-Screenshot Curtain, & Warning state
  const [fullscreenBreach, setFullscreenBreach] = useState(false);
  const [privacyCurtainReason, setPrivacyCurtainReason] = useState<string | null>(null);
  const [lockedReasonNotice, setLockedReasonNotice] = useState('');
  const [confirmCompleteOpen, setConfirmCompleteOpen] = useState(false);
  const [warningModal, setWarningModal] = useState<{
    level: 1 | 2;
    title: string;
    message: string;
    reason: string;
  } | null>(null);

  // Unlock status & optional manual token fallback on LOCKED screen
  const [unlockCode, setUnlockCode] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [unlockReadyHint, setUnlockReadyHint] = useState('');
  const [unlockSubmitting, setUnlockSubmitting] = useState(false);
  const [checkingUnlock, setCheckingUnlock] = useState(false);
  const [showManualTokenBox, setShowManualTokenBox] = useState(false);

  // Exam timer & live watermark timestamp
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const [timerInitialized, setTimerInitialized] = useState(false);
  const [watermarkTime, setWatermarkTime] = useState(() =>
    new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );

  // Refs to prevent duplicate / false-positive violations & enable 0ms synchronous DOM blackout
  const monitoringEnabledRef = useRef(false);
  const lastViolationTsRef = useRef<number>(0);
  const completingRef = useRef(false);
  const bearerRef = useRef<string | null>(null);
  const stageRef = useRef<PortalStage>('GATE');
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const gateFormRef = useRef<HTMLDivElement | null>(null);
  const examIframeRef = useRef<HTMLIFrameElement | null>(null);
  const instantBlackoutRef = useRef<HTMLDivElement | null>(null);
  const preScreenshotTsRef = useRef<number>(0);
  const preScreenshotResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hiddenSinceRef = useRef<number>(0);
  const hiddenViolationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recentQuickHideTsRef = useRef<number>(0);
  const lastBackPressTsRef = useRef<number>(0);
  const pendingReturnNoticeRef = useRef<{
    level: 1 | 2;
    title: string;
    message: string;
    reason: string;
  } | null>(null);

  const engageInstantBlackout = useCallback(() => {
    if (examIframeRef.current) {
      examIframeRef.current.style.visibility = 'hidden';
      examIframeRef.current.style.opacity = '0';
    }
    if (instantBlackoutRef.current) {
      instantBlackoutRef.current.style.display = 'flex';
    }
  }, []);

  const releaseInstantBlackout = useCallback(() => {
    if (instantBlackoutRef.current) {
      instantBlackoutRef.current.style.display = 'none';
    }
    if (examIframeRef.current) {
      examIframeRef.current.style.visibility = '';
      examIframeRef.current.style.opacity = '';
    }
  }, []);

  const activePublicExams = useMemo(
    () => publicExams.filter((e) => e.status === 'AKTIF'),
    [publicExams]
  );

  useEffect(() => {
    bearerRef.current = bearerToken;
  }, [bearerToken]);

  useEffect(() => {
    stageRef.current = stage;
  }, [stage]);

  // Toggle body print-block class exclusively during ACTIVE_EXAM
  useEffect(() => {
    if (stage === 'ACTIVE_EXAM') {
      document.body.classList.add('exam-active-lock');
    } else {
      document.body.classList.remove('exam-active-lock');
    }
    return () => {
      document.body.classList.remove('exam-active-lock');
    };
  }, [stage]);

  // Load public active exams for student reference (contains ZERO Google Form URLs)
  useEffect(() => {
    apiRequest<{ exams: PublicExamItem[] }>('/api/public/exams')
      .then((res) => setPublicExams(res.exams))
      .catch(() => {
        // Silent fallback
      });
  }, []);

  // Countdown timer & dynamic forensic watermark clock during ACTIVE_EXAM
  useEffect(() => {
    if (stage !== 'ACTIVE_EXAM' || !exam || !session?.started_at) {
      setTimerInitialized(false);
      return;
    }
    const endMs = new Date(session.started_at).getTime() + exam.durasi * 60 * 1000;
    const tick = () => {
      const diff = Math.max(0, Math.floor((endMs - Date.now()) / 1000));
      setRemainingSeconds(diff);
      setTimerInitialized(true);
      setWatermarkTime(
        new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      );
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [stage, exam, session?.started_at]);

  // Keep phone/tablet screen awake during ACTIVE_EXAM (Wake Lock API + auto re-acquire on visibility/tap)
  useEffect(() => {
    if (stage !== 'ACTIVE_EXAM') {
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
      return;
    }

    let cancelled = false;
    const requestWake = async () => {
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
        };
        if (nav.wakeLock && !cancelled && document.visibilityState === 'visible') {
          wakeLockRef.current = await nav.wakeLock.request('screen');
        }
      } catch {
        // Optional browser feature
      }
    };
    const onWakeRefresh = () => {
      if (document.visibilityState === 'visible') {
        void requestWake();
      }
    };

    void requestWake();
    document.addEventListener('visibilitychange', onWakeRefresh);
    window.addEventListener('pointerdown', onWakeRefresh, { passive: true });

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onWakeRefresh);
      window.removeEventListener('pointerdown', onWakeRefresh);
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, [stage]);

  const reportViolation = useCallback(async (eventType: ViolationType, detail: string) => {
    if (!monitoringEnabledRef.current || completingRef.current) return;
    if (stageRef.current !== 'ACTIVE_EXAM') return;
    const token = bearerRef.current;
    if (!token) return;

    // Cooldown 1800ms so simultaneous blur + visibilitychange counts as 1 clear incident
    const now = Date.now();
    if (
      eventType !== 'session_reconnect' &&
      eventType !== 'screenshot_attempt' &&
      now - lastViolationTsRef.current < 1800
    ) {
      return;
    }
    if (eventType === 'screenshot_attempt' && now - lastViolationTsRef.current < 1000) {
      return;
    }
    lastViolationTsRef.current = now;

    try {
      const res = await apiRequest<ViolationResponse>('/api/student/violation', {
        method: 'POST',
        token,
        body: { event_type: eventType, detail },
        keepalive: true,
      });
      if (!res.session) return;
      setSession(res.session);

      if (res.locked) {
        monitoringEnabledRef.current = false;
        setWarningModal(null);
        setFullscreenBreach(false);
        setPrivacyCurtainReason(null);
        setConfirmCompleteOpen(false);
        setLockedReasonNotice(detail);
        setStage('LOCKED');
        triggerWarningFeedback(3);
        void exitDeviceFullscreen();
      } else {
        const level = (res.warning_level === 2 ? 2 : 1) as 1 | 2;
        const notice = {
          level,
          title: res.modal_title,
          message: res.modal_message,
          reason: detail,
        };
        triggerWarningFeedback(level);
        if (document.visibilityState === 'hidden') {
          pendingReturnNoticeRef.current = notice;
        } else {
          setWarningModal(notice);
        }
      }
    } catch {
      // Network hiccup handled on reconnect
    }
  }, []);

  // Student WebSocket connection (reconnect detection, proctor unlock, remote force-lock & single-device enforcement)
  useEffect(() => {
    if (!bearerToken || !session) return;
    let ws: WebSocket | null = null;
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => {
        ws?.send(JSON.stringify({ type: 'auth', token: bearerToken }));
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as {
            type?: string;
            message?: string;
            session?: ExamSession;
          };
          if (msg.type === 'student:unlocked') {
            if (msg.session) setSession(msg.session);
            setUnlockCode('');
            setUnlockError('');
            setUnlockReadyHint('');
            setLockedReasonNotice('');
            setFullscreenBreach(false);
            setPrivacyCurtainReason(null);
            setShowManualTokenBox(false);
            setStage('INSTRUCTIONS');
            onNotify(
              'success',
              msg.message ||
                'Kunci ujian Anda telah dibuka oleh pengawas/admin! Tekan KUNCI LAYAR & MULAI UJIAN untuk melanjutkan.'
            );
          } else if (msg.type === 'student:unlock_ready' && msg.message) {
            setUnlockReadyHint(msg.message);
            onNotify('info', msg.message);
          } else if (msg.type === 'student:force_locked') {
            monitoringEnabledRef.current = false;
            if (msg.session) setSession(msg.session);
            setWarningModal(null);
            setFullscreenBreach(false);
            setPrivacyCurtainReason(null);
            setConfirmCompleteOpen(false);
            setLockedReasonNotice(
              msg.message || 'Sesi ujian Anda dikunci langsung oleh pengawas ruang.'
            );
            setStage('LOCKED');
            triggerWarningFeedback(3);
            void exitDeviceFullscreen();
            onNotify('danger', msg.message || 'Sesi ujian Anda dikunci langsung oleh pengawas.');
          } else if (msg.type === 'student:session_reset') {
            closed = true;
            monitoringEnabledRef.current = false;
            void exitDeviceFullscreen();
            setBearerToken(null);
            setSession(null);
            setWarningModal(null);
            setFullscreenBreach(false);
            setPrivacyCurtainReason(null);
            setConfirmCompleteOpen(false);
            setUnlockCode('');
            setUnlockError('');
            setUnlockReadyHint('');
            setLockedReasonNotice('');
            setStage('GATE');
            onNotify(
              'success',
              msg.message ||
                'Ujian Anda telah direset oleh petugas untuk REMIDI. Silakan masukkan token untuk mengerjakan ulang.'
            );
          } else if (msg.type === 'student:session_deleted') {
            closed = true;
            monitoringEnabledRef.current = false;
            void exitDeviceFullscreen();
            setBearerToken(null);
            setSession(null);
            setStudent(null);
            setExam(null);
            setWarningModal(null);
            setFullscreenBreach(false);
            setPrivacyCurtainReason(null);
            setConfirmCompleteOpen(false);
            setUnlockCode('');
            setUnlockError('');
            setUnlockReadyHint('');
            setLockedReasonNotice('');
            setStage('GATE');
            setError(
              msg.message ||
                'Sesi ujian Anda telah dihapus oleh admin/pengawas. Silakan hubungi petugas bila perlu masuk kembali.'
            );
            onNotify(
              'warning',
              msg.message || 'Sesi ujian Anda telah dihapus dari database oleh admin/pengawas.'
            );
          } else if (msg.type === 'student:session_replaced') {
            closed = true;
            monitoringEnabledRef.current = false;
            void exitDeviceFullscreen();
            setBearerToken(null);
            setSession(null);
            setStudent(null);
            setExam(null);
            setWarningModal(null);
            setPrivacyCurtainReason(null);
            setStage('GATE');
            setError(
              msg.message ||
                'Sesi ujian Anda dibuka di tab atau perangkat lain. Layar ini ditutup otomatis.'
            );
            onNotify(
              'danger',
              msg.message || 'Sesi ujian dipindahkan ke perangkat/tab lain.'
            );
          }
        } catch {
          // ignore
        }
      };
      ws.onclose = (ev) => {
        if (!closed && ev.code !== 4001) {
          reconnectTimer = setTimeout(connect, 3000);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [bearerToken, session?.session_id, onNotify, reportViolation]);

  // Automatic fallback check while LOCKED (ensures instant resume even if mobile WebSocket reconnected)
  useEffect(() => {
    if (stage !== 'LOCKED' || !bearerToken) return;
    let cancelled = false;

    const pollStatus = async () => {
      try {
        const res = await apiRequest<{ session: ExamSession }>('/api/student/session', {
          token: bearerToken,
        });
        if (!cancelled && res.session && res.session.status !== 'LOCKED') {
          setSession(res.session);
          setUnlockCode('');
          setUnlockError('');
          setUnlockReadyHint('');
          setLockedReasonNotice('');
          setFullscreenBreach(false);
          setPrivacyCurtainReason(null);
          setShowManualTokenBox(false);
          setStage(res.session.status === 'COMPLETED' ? 'COMPLETED' : 'INSTRUCTIONS');
          if (res.session.status !== 'COMPLETED') {
            onNotify(
              'success',
              'Kunci ujian Anda telah dibuka oleh pengawas/admin! Silakan lanjutkan ujian.'
            );
          }
        }
      } catch {
        // Retry on next tick
      }
    };

    const interval = setInterval(() => {
      void pollStatus();
    }, 3000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [stage, bearerToken, onNotify]);

  // Focused Anti-Cheat Listeners:
  // ONLY genuine Switch Tab, Screenshot, and Exit/Re-enter Exam attempts count as violations.
  // Phone popups, notifications, brief screen dim/sleep, keyboard resize, and WebSocket reconnects do NOT penalize students.
  useEffect(() => {
    if (stage !== 'ACTIVE_EXAM') {
      monitoringEnabledRef.current = false;
      setPrivacyCurtainReason(null);
      return;
    }

    // Lock body scrolling behind fixed exam container
    const prevOverflow = document.body.style.overflow;
    const prevOverscroll = document.body.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.body.style.overscrollBehavior = 'none';

    // Trap Browser/HP Back button: 1st accidental swipe only warns; repeated attempt to exit counts as violation
    const lockedUrl = window.location.href;
    window.history.pushState({ smesaExamLock: true }, '', lockedUrl);
    const onPopState = () => {
      if (stageRef.current === 'ACTIVE_EXAM' && !completingRef.current) {
        window.history.pushState({ smesaExamLock: true }, '', lockedUrl);
        const now = Date.now();
        if (monitoringEnabledRef.current && now - lastBackPressTsRef.current < 12000) {
          lastBackPressTsRef.current = 0;
          void reportViolation(
            'attempt_leave_page',
            'Peserta berulang kali menekan tombol Kembali untuk berusaha keluar dari halaman ujian'
          );
        } else {
          lastBackPressTsRef.current = now;
          onNotify(
            'warning',
            'Tombol Kembali dikunci selama ujian. Jika terus berusaha keluar, akan tercatat sebagai pelanggaran.'
          );
        }
      }
    };

    // Multi-Tab guard via BroadcastChannel (opening a 2nd exam tab in the same browser = switch tab)
    let tabChannel: BroadcastChannel | null = null;
    const tabInstanceId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        tabChannel = new BroadcastChannel('smesa-exam-lock-channel');
        tabChannel.postMessage({ type: 'exam_tab_active', tabId: tabInstanceId });
        tabChannel.onmessage = (ev) => {
          const data = ev.data as { type?: string; tabId?: string } | null;
          if (!data || data.tabId === tabInstanceId) return;
          if (data.type === 'exam_tab_active' && monitoringEnabledRef.current) {
            tabChannel?.postMessage({ type: 'exam_tab_conflict', tabId: tabInstanceId });
            setPrivacyCurtainReason('Terdeteksi membuka tab ujian ganda pada browser yang sama.');
            void reportViolation(
              'tab_switch',
              'Terdeteksi membuka tab ujian ganda secara bersamaan (switch tab)'
            );
          }
        };
      }
    } catch {
      // BroadcastChannel optional
    }

    // Grace period after entering locked exam screen
    const enableTimer = setTimeout(() => {
      monitoringEnabledRef.current = true;
    }, 950);

    const triggerScreenshotShield = (reason: string) => {
      // 0ms synchronous DOM hide before React even schedules a render
      engageInstantBlackout();
      setPrivacyCurtainReason(reason);
      overwriteClipboardForAntiScreenshot();
      void reportViolation('screenshot_attempt', reason);
    };

    const triggerPreScreenshotBlackout = () => {
      preScreenshotTsRef.current = Date.now();
      engageInstantBlackout();
      if (preScreenshotResetTimerRef.current) {
        clearTimeout(preScreenshotResetTimerRef.current);
      }
      // If no screenshot occurs within 1200ms, lift the temporary pre-shield cleanly without penalty
      preScreenshotResetTimerRef.current = setTimeout(() => {
        if (!document.hidden) {
          releaseInstantBlackout();
        }
      }, 1200);
    };

    const clearHiddenTimer = () => {
      if (hiddenViolationTimerRef.current) {
        clearTimeout(hiddenViolationTimerRef.current);
        hiddenViolationTimerRef.current = null;
      }
    };

    // Real Switch-Tab detection with 4.5s grace window so brief phone sleep/dim or popup never triggers false alarms
    const SWITCH_TAB_GRACE_MS = 4500;
    const onVisibilityChange = () => {
      if (!monitoringEnabledRef.current || completingRef.current) return;

      if (document.visibilityState === 'hidden') {
        // 0ms instant blackout for visual privacy while hidden
        engageInstantBlackout();

        // If preceded immediately by screenshot combo (Win+Shift / VolumeDown), count as screenshot_attempt
        if (Date.now() - preScreenshotTsRef.current < 2200) {
          preScreenshotTsRef.current = 0;
          triggerScreenshotShield(
            'Percobaan screenshot / tangkapan layar sistem terdeteksi saat halaman disembunyikan'
          );
          return;
        }

        const now = Date.now();
        hiddenSinceRef.current = now;
        clearHiddenTimer();

        // Catch rapid repeated peeking (leaving twice within 12s even briefly)
        const isRepeatedQuickSwitch =
          recentQuickHideTsRef.current > 0 && now - recentQuickHideTsRef.current < 12000;

        if (isRepeatedQuickSwitch) {
          recentQuickHideTsRef.current = 0;
          setPrivacyCurtainReason('Anda terdeteksi berpindah tab atau keluar-masuk halaman ujian.');
          void reportViolation(
            'tab_switch',
            'Peserta berulang kali berpindah tab / keluar-masuk halaman ujian'
          );
          return;
        }

        // Wait 4.5s before flagging tab_switch so brief accidental screen off / popup dismissal is ignored
        hiddenViolationTimerRef.current = setTimeout(() => {
          if (
            document.visibilityState === 'hidden' &&
            monitoringEnabledRef.current &&
            !completingRef.current
          ) {
            setPrivacyCurtainReason('Layar soal disembunyikan karena Anda berpindah tab atau aplikasi lain.');
            void reportViolation(
              'tab_switch',
              'Peserta benar-benar berpindah tab / meninggalkan aplikasi ujian (> 4 detik)'
            );
          }
        }, SWITCH_TAB_GRACE_MS);
      } else if (document.visibilityState === 'visible') {
        const hiddenDuration = hiddenSinceRef.current > 0 ? Date.now() - hiddenSinceRef.current : 0;
        hiddenSinceRef.current = 0;
        clearHiddenTimer();

        // If returned within the grace period (< 4.5s), treat as harmless popup / brief screen sleep and lift shield cleanly
        if (hiddenDuration > 0 && hiddenDuration < SWITCH_TAB_GRACE_MS && !pendingReturnNoticeRef.current) {
          recentQuickHideTsRef.current = Date.now();
          releaseInstantBlackout();
        }

        if (pendingReturnNoticeRef.current) {
          setWarningModal(pendingReturnNoticeRef.current);
          pendingReturnNoticeRef.current = null;
        }
      }
    };

    // Only flag pagehide when the browser is actually unloading/navigating away (not mobile bfcache/screen-off)
    const onPageHide = (e: PageTransitionEvent) => {
      if (!monitoringEnabledRef.current || completingRef.current) return;
      if (e.persisted) return;
      engageInstantBlackout();
      void reportViolation(
        'attempt_leave_page',
        'Peserta menutup atau keluar dari halaman ujian'
      );
    };

    // Do NOT penalize fullscreen exit caused by phone notifications/popups; just keep exam locked cleanly
    const onFullscreenChange = () => {
      if (isDocumentFullscreen()) {
        setFullscreenBreach(false);
      }
    };

    // Do NOT penalize normal window.blur (caused by Android/iOS notification popups, battery alerts, calls).
    // ONLY catch screenshot tools triggered right after Win+Shift / Cmd+Shift / VolumeDown.
    const onWindowBlur = () => {
      if (!monitoringEnabledRef.current || completingRef.current) return;
      if (Date.now() - preScreenshotTsRef.current < 2200) {
        preScreenshotTsRef.current = 0;
        triggerScreenshotShield(
          'Percobaan screenshot / Snipping Tool / tangkapan layar sistem terdeteksi'
        );
      }
    };

    // Genuine attempt to close or reload the exam page
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!monitoringEnabledRef.current || completingRef.current) return;
      void reportViolation(
        'attempt_leave_page',
        'Peserta berusaha menutup, memuat ulang, atau keluar dari halaman ujian'
      );
      e.preventDefault();
      e.returnValue = '';
    };

    const onBeforePrint = () => {
      if (!monitoringEnabledRef.current || completingRef.current) return;
      triggerScreenshotShield('Percobaan mencetak atau menyimpan soal sebagai PDF terdeteksi');
    };

    // Mobile 3-finger screenshot gesture detection (Xiaomi, Oppo, Vivo, Realme, Infinix, OnePlus, etc.)
    const onMultiFingerTouch = (e: TouchEvent) => {
      if (!monitoringEnabledRef.current || completingRef.current) return;
      if (e.touches && e.touches.length >= 3) {
        e.preventDefault();
        e.stopPropagation();
        triggerScreenshotShield(
          'Gestur 3 jari di layar HP (indikasi screenshot layar) terdeteksi dan diblokir'
        );
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const ctrlOrMeta = e.ctrlKey || e.metaKey;

      // 1. Direct Screenshot / Web Capture / Print Shortcuts (Chrome, Firefox, Microsoft Edge, Windows, macOS)
      const isPrintScreen = e.key === 'PrintScreen' || e.code === 'PrintScreen' || e.keyCode === 44;
      const isBrowserScreenshotCombo =
        (e.ctrlKey && e.shiftKey && ['s', 'x', 'p'].includes(key)) || // Edge Web Capture/Select, Firefox Screenshot, Chrome Command Capture
        (e.metaKey && e.shiftKey && ['3', '4', '5', '6', 's'].includes(key)) || // Win+Shift+S, macOS Cmd+Shift+3/4/5
        (ctrlOrMeta && key === 'p'); // Print / Save PDF

      if (isPrintScreen || isBrowserScreenshotCombo) {
        e.preventDefault();
        e.stopPropagation();
        const comboDesc = isPrintScreen
          ? 'Tombol PrintScreen'
          : e.ctrlKey && e.shiftKey && key === 's'
          ? 'Ctrl+Shift+S (Screenshot Firefox / Edge Web Capture)'
          : e.ctrlKey && e.shiftKey && key === 'x'
          ? 'Ctrl+Shift+X (Edge Web Select)'
          : e.ctrlKey && e.shiftKey && key === 'p'
          ? 'Ctrl+Shift+P (Chrome/Edge Capture Command)'
          : `${e.metaKey ? 'Win/Cmd' : 'Ctrl'}+${e.shiftKey ? 'Shift+' : ''}${key.toUpperCase()}`;
        triggerScreenshotShield(`Percobaan tangkapan layar / cetak soal terdeteksi (${comboDesc})`);
        return;
      }

      // 1b. Pre-emptive 0ms blackout when Win+Shift / Cmd+Shift or VolumeDown hardware key is held
      if (
        (e.metaKey && e.shiftKey) ||
        e.key === 'AudioVolumeDown' ||
        e.key === 'VolumeDown'
      ) {
        triggerPreScreenshotBlackout();
        return;
      }

      // 2. Silently block DevTools / Copy / Cut / Paste shortcuts without causing false-positive strikes
      const isBlockedUtilityShortcut =
        e.key === 'F12' ||
        (ctrlOrMeta && ['u', 's', 'c', 'x', 'v', 'a'].includes(key)) ||
        (ctrlOrMeta && e.shiftKey && ['i', 'j', 'c', 'k'].includes(key));
      if (isBlockedUtilityShortcut) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    // Chrome, Firefox & Edge often deliver PrintScreen only on keyup (after OS intercepts keydown)
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen' || e.code === 'PrintScreen' || e.keyCode === 44) {
        e.preventDefault();
        e.stopPropagation();
        triggerScreenshotShield('Tombol PrintScreen (tangkapan layar browser) terdeteksi');
      }
    };

    // Block clipboard copy/cut/paste silently (protection without disruptive strike modal)
    const onClipboardBlocked = (e: ClipboardEvent) => {
      e.preventDefault();
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const onDragStart = (e: DragEvent) => {
      e.preventDefault();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange as EventListener);
    document.addEventListener('copy', onClipboardBlocked, true);
    document.addEventListener('cut', onClipboardBlocked, true);
    document.addEventListener('paste', onClipboardBlocked, true);
    document.addEventListener('dragstart', onDragStart, true);
    document.addEventListener('touchstart', onMultiFingerTouch, { capture: true, passive: false });
    document.addEventListener('touchmove', onMultiFingerTouch, { capture: true, passive: false });
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('popstate', onPopState);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('contextmenu', onContextMenu);

    return () => {
      clearTimeout(enableTimer);
      clearHiddenTimer();
      if (preScreenshotResetTimerRef.current) clearTimeout(preScreenshotResetTimerRef.current);
      if (tabChannel) tabChannel.close();
      monitoringEnabledRef.current = false;
      releaseInstantBlackout();
      document.body.style.overflow = prevOverflow;
      document.body.style.overscrollBehavior = prevOverscroll;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange as EventListener);
      document.removeEventListener('copy', onClipboardBlocked, true);
      document.removeEventListener('cut', onClipboardBlocked, true);
      document.removeEventListener('paste', onClipboardBlocked, true);
      document.removeEventListener('dragstart', onDragStart, true);
      document.removeEventListener('touchstart', onMultiFingerTouch, true);
      document.removeEventListener('touchmove', onMultiFingerTouch, true);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('contextmenu', onContextMenu);
    };
  }, [
    stage,
    reportViolation,
    onNotify,
    engageInstantBlackout,
    releaseInstantBlackout,
  ]);

  async function handleValidateToken(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const payload = await apiRequest<StudentSessionPayload>('/api/student/validate-token', {
        method: 'POST',
        body: {
          nis,
          token_code: tokenCode,
          exam_id: selectedExamId || undefined,
        },
      });
      setBearerToken(payload.token);
      setSession(payload.session);
      setStudent(payload.student);
      setExam(payload.exam);
      setLockedReasonNotice('');
      setStage('INSTRUCTIONS');
      onNotify('success', `Selamat datang, ${payload.student.nama}. Silakan baca tata tertib ujian.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memvalidasi token ujian.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleActivateFullscreen() {
    if (!bearerToken) return;
    setError('');
    let nativeFullscreenOk = false;
    try {
      nativeFullscreenOk = await requestDeviceFullscreen();
    } catch {
      nativeFullscreenOk = false;
    }

    setFullscreenBreach(false);
    setPrivacyCurtainReason(null);

    try {
      const res = await apiRequest<{ session: ExamSession }>('/api/student/fullscreen', {
        method: 'POST',
        token: bearerToken,
      });
      setSession(res.session);
      setWarningModal(null);
      setStage('ACTIVE_EXAM');
      if (!nativeFullscreenOk) {
        onNotify(
          'info',
          'Mode layar terkunci HP/Perangkat aktif. Proteksi anti-screenshot, anti-pindah aplikasi, dan watermark berjalan penuh.'
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memulai sesi ujian.');
    }
  }

  async function handleReturnToFullscreen() {
    setWarningModal(null);
    setPrivacyCurtainReason(null);
    releaseInstantBlackout();
    let ok = isDocumentFullscreen();
    if (!ok) {
      try {
        ok = await requestDeviceFullscreen();
      } catch {
        ok = false;
      }
    }
    setFullscreenBreach(false);
    if (bearerToken) {
      apiRequest('/api/student/fullscreen', { method: 'POST', token: bearerToken }).catch(() => {});
    }
  }

  async function handleUnlockWithNewToken(e: FormEvent) {
    e.preventDefault();
    if (!bearerToken) return;
    setUnlockError('');
    setUnlockSubmitting(true);
    try {
      const res = await apiRequest<{ session: ExamSession; active_token_code: string }>(
        '/api/student/unlock-resume',
        {
          method: 'POST',
          token: bearerToken,
          body: { token_code: unlockCode },
        }
      );
      setSession(res.session);
      setUnlockCode('');
      setUnlockReadyHint('');
      setLockedReasonNotice('');
      setFullscreenBreach(false);
      setPrivacyCurtainReason(null);
      setStage('INSTRUCTIONS');
      onNotify('success', 'Sesi berhasil dibuka kembali! Kunci layar penuh untuk melanjutkan ujian.');
    } catch (err) {
      setUnlockError(err instanceof ApiError ? err.message : 'Token baru tidak valid.');
    } finally {
      setUnlockSubmitting(false);
    }
  }

  async function handleCompleteExam() {
    if (!bearerToken) return;
    setConfirmCompleteOpen(false);
    completingRef.current = true;
    monitoringEnabledRef.current = false;
    setPrivacyCurtainReason(null);
    try {
      const res = await apiRequest<{ session: ExamSession }>('/api/student/complete', {
        method: 'POST',
        token: bearerToken,
      });
      setSession(res.session);
      await exitDeviceFullscreen();
      setStage('COMPLETED');
      onNotify('success', 'Ujian Anda telah selesai dan tercatat di sistem.');
    } catch (err) {
      completingRef.current = false;
      onNotify('danger', err instanceof ApiError ? err.message : 'Gagal menyelesaikan ujian.');
    }
  }

  function resetToGate() {
    completingRef.current = false;
    monitoringEnabledRef.current = false;
    setBearerToken(null);
    setSession(null);
    setStudent(null);
    setExam(null);
    setNis('');
    setTokenCode('');
    setUnlockCode('');
    setWarningModal(null);
    setFullscreenBreach(false);
    setPrivacyCurtainReason(null);
    setLockedReasonNotice('');
    setConfirmCompleteOpen(false);
    setStage('GATE');
  }

  function handleQuickSelectExam(examId: string) {
    setSelectedExamId(examId);
    gateFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const formatCountdown = (totalSec: number) => {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  };

  // =========================================================================
  // ACTIVE EXAM WORKSPACE (TRUE LOCKED VIEWPORT + ANTI-SCREENSHOT SHIELD)
  // =========================================================================
  if (stage === 'ACTIVE_EXAM' && exam && student && session) {
    const embedUrl = getGoogleFormEmbedUrl(exam.google_form_url);
    const shieldExamContent =
      Boolean(warningModal) || fullscreenBreach || Boolean(privacyCurtainReason);
    const isTimeUp = timerInitialized && remainingSeconds === 0;
    const watermarkText = `${student.nis} · ${student.nama} · ${student.kelas} · ${watermarkTime}`;

    return (
      <div
        onContextMenu={(e) => e.preventDefault()}
        className="exam-shield-root fixed inset-0 z-40 h-[100dvh] w-screen flex flex-col bg-[#0B1F3A] overflow-hidden overscroll-none select-none"
      >
        {/* Ultra-Compact Mobile-First Locked Exam Header (<8% mobile height) */}
        <header className="shrink-0 bg-[#0B1F3A] text-white px-2.5 sm:px-5 h-12 sm:h-14 flex items-center justify-between gap-2 sm:gap-4 border-b border-blue-900/80">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <BrandMark size="xs" />
            <div className="min-w-0">
              <div className="text-xs sm:text-sm font-bold truncate leading-tight">
                {exam.nama_ujian}
              </div>
              <div className="text-[10px] sm:text-xs text-blue-200 truncate leading-tight">
                {student.nama} · {student.kelas}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* Violation Counter */}
            <div
              className={`px-2 py-1 rounded-md text-[11px] sm:text-xs font-mono tabular-nums font-bold border ${
                session.violation_count === 0
                  ? 'bg-emerald-950/70 border-emerald-500/40 text-emerald-300'
                  : session.violation_count === 1
                  ? 'bg-amber-950/80 border-amber-400/60 text-amber-300'
                  : 'bg-red-950/90 border-red-400/70 text-red-200'
              }`}
              title="Jumlah pelanggaran tercatat"
            >
              <span className="hidden md:inline">Pelanggaran: </span>
              {session.violation_count}/3
            </div>

            {/* Countdown Timer */}
            <div
              className={`flex items-center gap-1 font-mono tabular-nums text-xs sm:text-sm font-semibold px-2 sm:px-3 py-1 rounded-md ${
                isTimeUp || remainingSeconds <= 300
                  ? 'bg-red-700 text-white'
                  : 'bg-white/10 text-white'
              }`}
            >
              <Clock className="w-3.5 h-3.5 text-blue-200 shrink-0" />
              <span>{formatCountdown(remainingSeconds)}</span>
            </div>

            {/* Complete Exam Trigger */}
            <button
              type="button"
              onClick={() => setConfirmCompleteOpen(true)}
              className="min-h-[36px] sm:min-h-[38px] px-2.5 sm:px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white text-xs font-bold transition-colors whitespace-nowrap shrink-0"
            >
              Selesai
            </button>
          </div>
        </header>

        {/* Time-Up Urgent Bar */}
        {isTimeUp && (
          <div className="shrink-0 bg-red-700 text-white px-3 py-2 text-xs font-bold flex items-center justify-between gap-3">
            <span>Waktu ujian telah habis! Segera tekan Kirim (Submit) pada formulir lalu tekan Selesai.</span>
            <button
              type="button"
              onClick={() => setConfirmCompleteOpen(true)}
              className="px-3 py-1 rounded bg-white text-red-800 font-bold text-xs whitespace-nowrap shrink-0"
            >
              Selesaikan Sekarang
            </button>
          </div>
        )}

        {/* Embedded Google Form Area + Dynamic Forensic Anti-Leak Watermark + 0ms Instant Blackout Shields */}
        <main className="flex-1 relative bg-white overflow-hidden">
          <iframe
            ref={examIframeRef}
            src={embedUrl}
            title="Lembar Soal Ujian Terkunci"
            className={`w-full h-full border-0 ${
              shieldExamContent ? 'opacity-0 pointer-events-none invisible' : 'opacity-100 visible'
            }`}
            sandbox="allow-forms allow-scripts allow-same-origin"
            referrerPolicy="no-referrer"
          />

          {/* 0ms Synchronous DOM Blackout Layer (Blocks frame capture before React re-renders) */}
          <div
            ref={instantBlackoutRef}
            style={{ display: 'none' }}
            aria-hidden="true"
            className="absolute inset-0 z-20 bg-[#0B1F3A] text-white items-center justify-center p-6 text-center"
          >
            <div className="space-y-2 max-w-sm">
              <div className="text-sm font-extrabold uppercase tracking-wide text-red-300">
                Layar Dilindungi — UJIAN LOCK SMESA
              </div>
              <p className="text-xs text-blue-100">
                Tangkapan layar (screenshot), cetak soal, dan perpindahan jendela dilarang selama ujian.
              </p>
            </div>
          </div>

          {/* Dynamic Forensic Anti-Screenshot / Anti-Photo Identity Overlay (pointer-events-none) */}
          {!shieldExamContent && (
            <div
              aria-hidden="true"
              className="pointer-events-none select-none absolute inset-0 z-10 overflow-hidden grid grid-cols-2 sm:grid-cols-4 gap-4 p-3 opacity-[0.095]"
            >
              {Array.from({ length: 16 }).map((_, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-center -rotate-24 text-[10px] sm:text-xs font-mono font-bold text-slate-900 whitespace-nowrap"
                >
                  SMESA · {watermarkText}
                </div>
              ))}
            </div>
          )}

          {/* Instant Anti-Screenshot / Focus-Loss / Split-Screen Opaque Blackout Curtain */}
          {privacyCurtainReason && !warningModal && (
            <div className="absolute inset-0 z-30 bg-[#0B1F3A] text-white flex items-center justify-center p-4 sm:p-6">
              <div className="max-w-md w-full bg-white text-slate-900 rounded-2xl p-6 shadow-2xl space-y-4 text-center">
                <div className="w-14 h-14 rounded-full bg-red-100 text-red-700 mx-auto flex items-center justify-center">
                  <EyeOff className="w-7 h-7" />
                </div>
                <div className="space-y-1.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-red-700">
                    Proteksi Anti-Screenshot & Anti-Kecurangan
                  </div>
                  <h2 className="text-lg font-extrabold text-[#0B1F3A]">Layar Soal Disembunyikan</h2>
                  <p className="text-sm text-slate-600 leading-relaxed">{privacyCurtainReason}</p>
                </div>
                <button
                  type="button"
                  onClick={handleReturnToFullscreen}
                  className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#0B1F3A] hover:bg-blue-900 text-white text-sm font-bold transition-colors flex items-center justify-center gap-2"
                >
                  <Maximize className="w-4 h-4" />
                  Kembali ke Layar Soal Terkunci
                </button>
              </div>
            </div>
          )}

          {/* Opaque Fullscreen Lock Shield when student exits fullscreen */}
          {fullscreenBreach && !privacyCurtainReason && !warningModal && (
            <div className="absolute inset-0 z-30 bg-[#0B1F3A] text-white flex items-center justify-center p-4 sm:p-6">
              <div className="max-w-md w-full bg-white text-slate-900 rounded-2xl p-6 shadow-2xl space-y-4 text-center">
                <div className="w-14 h-14 rounded-full bg-amber-100 text-amber-700 mx-auto flex items-center justify-center">
                  <Lock className="w-7 h-7" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-lg font-extrabold text-[#0B1F3A]">Layar Soal Disembunyikan</h2>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Anda keluar dari mode Layar Penuh. Soal ujian dikunci sementara hingga Anda kembali ke mode
                    Fullscreen.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleReturnToFullscreen}
                  className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold transition-colors flex items-center justify-center gap-2"
                >
                  <Maximize className="w-4 h-4" />
                  Kembali ke Layar Penuh & Lanjutkan
                </button>
              </div>
            </div>
          )}
        </main>

        {/* Secure Footer Strip (No external Google Form link shown) */}
        <footer className="shrink-0 bg-slate-900 text-blue-100/90 px-3 sm:px-5 py-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] text-[11px] flex items-center justify-between gap-2 border-t border-slate-800">
          <span className="inline-flex items-center gap-1.5 truncate">
            <Lock className="w-3 h-3 text-emerald-400 shrink-0" />
            <span className="truncate">
              Layar Terkunci · Anti-Screenshot & Tautan Disembunyikan
            </span>
          </span>
          <span className="hidden sm:inline text-blue-200/80 whitespace-nowrap">
            Tekan Kirim (Submit) di formulir sebelum klik Selesai
          </span>
        </footer>

        {/* CRYSTAL-CLEAR WARNING 1 / WARNING 2 FULL-SCREEN BLOCKING MODAL */}
        {warningModal && (
          <div className="fixed inset-0 z-50 bg-slate-950/95 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white border-2 border-white/20 rounded-2xl max-w-md w-full shadow-2xl overflow-hidden">
              <div
                className={`px-5 py-5 flex items-center gap-3.5 text-white ${
                  warningModal.level === 2 ? 'bg-red-700' : 'bg-amber-600'
                }`}
              >
                <div className="w-12 h-12 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-7 h-7" />
                </div>
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider opacity-90">
                    Pelanggaran {session.violation_count} dari 3
                  </div>
                  <h2 className="text-xl font-black tracking-tight leading-tight">
                    {warningModal.title}
                  </h2>
                </div>
              </div>

              <div className="p-5 sm:p-6 space-y-4">
                {/* Visual 3-Step Violation Bar */}
                <div className="grid grid-cols-3 gap-2">
                  {[1, 2, 3].map((step) => (
                    <div
                      key={step}
                      className={`h-2 rounded-full ${
                        step <= session.violation_count
                          ? warningModal.level === 2
                            ? 'bg-red-600'
                            : 'bg-amber-500'
                          : 'bg-slate-200'
                      }`}
                    />
                  ))}
                </div>

                <p className="text-base text-slate-900 whitespace-pre-line leading-snug font-bold">
                  {warningModal.message}
                </p>

                <div className="p-3.5 rounded-xl bg-slate-100 border border-slate-200 text-xs text-slate-700 space-y-1">
                  <div className="font-bold text-slate-900">Detail Aktivitas Terdeteksi:</div>
                  <div>{warningModal.reason}</div>
                </div>

                <div
                  className={`p-3.5 rounded-xl border text-xs leading-relaxed font-medium ${
                    warningModal.level === 2
                      ? 'bg-red-50 border-red-300 text-red-900'
                      : 'bg-amber-50 border-amber-300 text-amber-900'
                  }`}
                >
                  {warningModal.level === 2 ? (
                    <>
                      <strong>PERINGATAN TERAKHIR!</strong> Satu pelanggaran lagi akan{' '}
                      <strong>MENGUNCI UJIAN ANDA OTOMATIS</strong>. Anda harus melapor kepada{' '}
                      <strong>pengawas / admin</strong> untuk membuka kembali kunci ujian.
                    </>
                  ) : (
                    <>
                      Jangan screenshot, keluar layar penuh, atau pindah aplikasi. Pada pelanggaran ke-3, sesi
                      ujian Anda akan <strong>dikunci otomatis</strong>.
                    </>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleReturnToFullscreen}
                  className="w-full min-h-[48px] py-3 px-4 rounded-xl bg-[#0B1F3A] hover:bg-blue-900 active:bg-slate-950 text-white text-sm font-bold transition-colors flex items-center justify-center gap-2"
                >
                  <Maximize className="w-4 h-4 shrink-0" />
                  Kembali ke Layar Penuh & Lanjutkan Ujian
                </button>
              </div>
            </div>
          </div>
        )}

        {/* CONFIRM COMPLETE MODAL */}
        {confirmCompleteOpen && !warningModal && (
          <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white border border-slate-200 rounded-2xl max-w-sm w-full shadow-2xl overflow-hidden">
              <div className="bg-[#0B1F3A] text-white px-5 py-4">
                <h2 className="text-base font-bold">Konfirmasi Selesai Ujian</h2>
                <p className="text-xs text-blue-200 mt-0.5">{exam.nama_ujian}</p>
              </div>
              <div className="p-5 space-y-4">
                <p className="text-sm text-slate-700 leading-relaxed">
                  Pastikan Anda sudah menekan tombol <strong>Kirim (Submit)</strong> pada lembar soal Google
                  Form sebelum menyelesaikan sesi ujian ini.
                </p>
                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setConfirmCompleteOpen(false)}
                    className="min-h-[46px] px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    Kembali ke Soal
                  </button>
                  <button
                    type="button"
                    onClick={handleCompleteExam}
                    className="min-h-[46px] px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                  >
                    Ya, Selesai Ujian
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // LOCKED SCREEN (DIRECT 1-CLICK UNLOCK BY PENGAWAS / ADMIN — NO TOKEN NEEDED)
  // =========================================================================
  if (stage === 'LOCKED' && student && exam) {
    const handleCheckUnlockNow = async () => {
      if (!bearerToken) return;
      setCheckingUnlock(true);
      setUnlockError('');
      try {
        const res = await apiRequest<{ session: ExamSession }>('/api/student/session', {
          token: bearerToken,
        });
        if (res.session && res.session.status !== 'LOCKED') {
          setSession(res.session);
          setUnlockReadyHint('');
          setLockedReasonNotice('');
          setFullscreenBreach(false);
          setPrivacyCurtainReason(null);
          setShowManualTokenBox(false);
          setStage(res.session.status === 'COMPLETED' ? 'COMPLETED' : 'INSTRUCTIONS');
          if (res.session.status !== 'COMPLETED') {
            onNotify('success', 'Kunci ujian sudah dibuka oleh pengawas/admin! Silakan lanjutkan ujian.');
          }
        } else {
          setUnlockError('Sesi masih terkunci. Silakan minta pengawas/admin menekan tombol Buka Kunci.');
        }
      } catch {
        setUnlockError('Gagal memeriksa status sesi. Pastikan koneksi internet aktif lalu coba lagi.');
      } finally {
        setCheckingUnlock(false);
      }
    };

    return (
      <div className="exam-shield-root min-h-[100dvh] bg-[#0B1F3A] flex items-center justify-center p-4 sm:p-6">
        <div className="bg-white rounded-2xl max-w-lg w-full border-2 border-red-500/30 shadow-2xl overflow-hidden">
          <div className="bg-red-700 text-white px-5 sm:px-6 py-5 sm:py-6 flex items-center gap-4">
            <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <Lock className="w-7 h-7" />
            </div>
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-red-100">
                Pelanggaran {session?.violation_count ?? 3} / 3 · Sesi Dihentikan
              </div>
              <h1 className="text-xl sm:text-2xl font-black tracking-tight mt-0.5">UJIAN TERKUNCI</h1>
              <p className="text-xs text-red-100 mt-0.5">
                Akses lembar soal ditutup sementara hingga dibuka oleh pengawas atau admin
              </p>
            </div>
          </div>

          <div className="p-5 sm:p-6 space-y-5">
            <div className="p-4 rounded-xl bg-red-50 border border-red-200 space-y-1.5">
              <p className="text-base font-extrabold text-red-900">
                Silakan hubungi pengawas atau admin untuk membuka kunci ujian Anda.
              </p>
              {lockedReasonNotice && (
                <p className="text-xs text-red-800 font-medium">{lockedReasonNotice}</p>
              )}
              <p className="text-xs sm:text-sm text-slate-700 pt-1">
                Peserta: <strong className="text-slate-900">{student.nama}</strong> ({student.nis} ·{' '}
                {student.kelas})
                <br />
                Ujian: <strong className="text-slate-900">{exam.nama_ujian}</strong> ({exam.mata_pelajaran})
              </p>
            </div>

            <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-xs sm:text-sm text-amber-950 leading-relaxed space-y-2">
              <div className="font-extrabold flex items-center gap-2 text-red-800 uppercase tracking-wide text-xs">
                <AlertTriangle className="w-4 h-4 shrink-0 text-red-700" />
                <span>Peringatan</span>
              </div>
              <p className="font-medium text-slate-900">
                Anda telah melakukan pelanggaran/ketidak jujuran/tidak percaya diri dengan kemampuan pribadi Anda
                sehingga terindikasi melakukan kecurangan saat ujian.
              </p>
              <p className="text-slate-800">
                Minta kepada petugas untuk membuka kunci sehingga dapat melanjutkan ujian kembali dan berjanjilah
                tidak melakukan kecurangan lagi, jika tetap maka{' '}
                <strong className="text-red-700">nilai otomatis 0</strong>.
              </p>
            </div>

            {unlockReadyHint && (
              <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-semibold flex items-start gap-2.5">
                <Info className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
                <span>{unlockReadyHint}</span>
              </div>
            )}

            {unlockError && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 font-semibold">
                {unlockError}
              </div>
            )}

            <button
              type="button"
              onClick={handleCheckUnlockNow}
              disabled={checkingUnlock}
              className="w-full min-h-[48px] py-3 px-4 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-bold transition-colors flex items-center justify-center gap-2"
            >
              <RefreshCw className={`w-4 h-4 ${checkingUnlock ? 'animate-spin' : ''}`} />
              {checkingUnlock ? 'Memeriksa Status Buka Kunci...' : 'Cek Status & Lanjutkan Ujian'}
            </button>

            {/* Optional collapsible manual unlock token fallback */}
            <div className="pt-2 border-t border-slate-100 space-y-3">
              <button
                type="button"
                onClick={() => setShowManualTokenBox((prev) => !prev)}
                className="text-xs font-medium text-slate-500 hover:text-slate-800 underline"
              >
                {showManualTokenBox
                  ? 'Sembunyikan input token manual'
                  : 'Punya Token Buka Kunci manual dari pengawas? (Opsional)'}
              </button>

              {showManualTokenBox && (
                <form onSubmit={handleUnlockWithNewToken} className="space-y-2.5 pt-1">
                  <input
                    id="unlock-token-input"
                    type="text"
                    required
                    autoComplete="off"
                    value={unlockCode}
                    onChange={(e) => setUnlockCode(e.target.value.replace(/\s+/g, '').toUpperCase())}
                    placeholder="Contoh: K7M4P9 (6 karakter)"
                    className="w-full min-h-[46px] px-4 py-2.5 text-base font-mono tracking-wider uppercase border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                  />
                  <button
                    type="submit"
                    disabled={unlockSubmitting}
                    className="w-full min-h-[44px] py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white text-xs font-bold transition-colors"
                  >
                    {unlockSubmitting ? 'Memvalidasi Token...' : 'Buka dengan Token Manual'}
                  </button>
                </form>
              )}
            </div>

            <div className="pt-1 flex flex-wrap justify-between items-center gap-2 text-xs text-slate-500">
              <span className="font-semibold text-red-700">Status: TERKUNCI (Menunggu Pengawas)</span>
              <button
                type="button"
                onClick={resetToGate}
                className="text-slate-600 hover:text-slate-900 underline inline-flex items-center gap-1 min-h-[40px]"
              >
                <LogOut className="w-3.5 h-3.5" />
                Kembali ke Gerbang
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // COMPLETED SCREEN
  // =========================================================================
  if (stage === 'COMPLETED' && student && exam) {
    return (
      <div className="min-h-[100dvh] bg-slate-50 flex items-center justify-center p-4 sm:p-6">
        <div className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full p-6 sm:p-8 text-center space-y-5 shadow-xs">
          <div className="w-14 h-14 rounded-full bg-emerald-50 text-emerald-700 mx-auto flex items-center justify-center border border-emerald-200">
            <CheckCircle2 className="w-8 h-8" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-2xl font-bold text-slate-900">Ujian Selesai</h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              Terima kasih, <strong className="text-slate-900">{student.nama}</strong> ({student.nis}). Sesi
              ujian Anda pada <strong className="text-slate-900">{exam.nama_ujian}</strong> telah tercatat
              selesai.
            </p>
          </div>
          <div className="py-3 px-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 flex flex-wrap items-center justify-center gap-3">
            <span>Kelas: {student.kelas}</span>
            <span aria-hidden="true">·</span>
            <span>Total Pelanggaran: {session?.violation_count ?? 0}</span>
          </div>
          <button
            type="button"
            onClick={resetToGate}
            className="w-full sm:w-auto min-h-[48px] px-6 py-2.5 rounded-xl bg-[#0B1F3A] hover:bg-blue-900 text-white text-sm font-semibold transition-colors"
          >
            Kembali ke Halaman Gerbang Siswa
          </button>
        </div>
      </div>
    );
  }

  // =========================================================================
  // INSTRUCTIONS & FULLSCREEN LOCK ACTIVATION STAGE
  // =========================================================================
  if (stage === 'INSTRUCTIONS' && student && exam) {
    return (
      <div className="min-h-[100dvh] bg-slate-50 flex flex-col">
        <header className="bg-white border-b border-slate-200 px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <BrandMark size="xs" />
            <span className="text-sm sm:text-base font-bold tracking-tight text-[#0B1F3A]">
              UJIAN LOCK SMESA
            </span>
          </div>
          <div className="text-xs text-slate-500 hidden sm:block truncate">
            {student.nama} · NIS {student.nis} · {student.kelas}
          </div>
          <button
            type="button"
            onClick={resetToGate}
            className="min-h-[40px] px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:text-slate-900 border border-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            Keluar
          </button>
        </header>

        <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-2xl w-full overflow-hidden shadow-xs">
            <div className="bg-[#0B1F3A] text-white px-5 sm:px-7 py-5 sm:py-6 flex items-center gap-3.5">
              <BrandMark size="md" />
              <div className="min-w-0">
                <h1 className="text-lg sm:text-xl font-bold leading-snug">{exam.nama_ujian}</h1>
                <p className="text-xs text-blue-200 mt-1">
                  {exam.mata_pelajaran} · {exam.kelas} · Durasi {exam.durasi} Menit
                </p>
              </div>
            </div>

            <div className="p-5 sm:p-7 space-y-5">
              {error && (
                <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-semibold">
                  {error}
                </div>
              )}

              {/* Clear 3-Item Security Protection Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="font-bold text-[#0B1F3A]">Anti Pindah Tab & Aplikasi</div>
                  <div className="text-slate-600 mt-0.5">
                    Berpindah tab/aplikasi lain atau membuka tab ganda otomatis tercatat.
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="font-bold text-[#0B1F3A]">Proteksi Anti-Screenshot</div>
                  <div className="text-slate-600 mt-0.5">
                    Tirai pengaman instan, blokir cetak layar, & watermark NIS/Nama.
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="font-bold text-[#0B1F3A]">Anti Keluar-Masuk Ujian</div>
                  <div className="text-slate-600 mt-0.5">
                    Menutup, muat ulang, atau keluar-masuk halaman ujian tercatat otomatis.
                  </div>
                </div>
              </div>

              <div className="space-y-2.5">
                <h2 className="text-sm font-bold text-slate-900">Tata Tertib Singkat Peserta</h2>
                <ol className="space-y-2 text-xs sm:text-sm text-slate-700 list-decimal pl-5 leading-relaxed">
                  <li>
                    Tekan <strong>KUNCI LAYAR & MULAI UJIAN</strong> untuk membuka lembar soal dalam mode
                    terkunci (mendukung HP Android, iOS, Tablet, Chromebook, dan Komputer).
                  </li>
                  <li>
                    Pelanggaran hanya dicatat untuk tindakan nyata: <strong>berpindah tab/aplikasi lain</strong>,{' '}
                    <strong>mengambil screenshot / cetak layar</strong>, serta{' '}
                    <strong>berusaha keluar-masuk atau memuat ulang halaman ujian</strong>. Popup notifikasi HP
                    atau layar mati sebentar tidak dianggap pelanggaran.
                  </li>
                  <li>
                    Pelanggaran ke-1 & ke-2 langsung menyembunyikan layar soal dan menampilkan{' '}
                    <strong>Peringatan Resmi</strong>. Pelanggaran ke-3 <strong>mengunci ujian otomatis</strong>{' '}
                    hingga dibuka kembali oleh pengawas atau admin.
                  </li>
                  <li>
                    Pastikan sudah menekan tombol <strong>Kirim (Submit)</strong> di dalam formulir soal sebelum
                    menekan tombol <strong>Selesai</strong>.
                  </li>
                </ol>
              </div>

              <div className="pt-3 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 border-t border-slate-100">
                <div className="text-xs text-slate-500">
                  Peserta: <strong className="text-slate-900">{student.nama}</strong> ({student.nis} ·{' '}
                  {student.kelas})
                </div>
                <button
                  type="button"
                  onClick={handleActivateFullscreen}
                  className="w-full sm:w-auto min-h-[48px] px-6 py-3 rounded-xl bg-blue-700 hover:bg-blue-800 active:bg-blue-900 text-white text-sm font-bold transition-colors flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
                >
                  <Maximize className="w-4 h-4" />
                  KUNCI LAYAR & MULAI UJIAN
                </button>
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // =========================================================================
  // DEFAULT STAGE: STUDENT EXAM GATE (MOBILE-FIRST + EASY 3-STEP UX)
  // =========================================================================
  return (
    <div className="min-h-[100dvh] bg-slate-50 flex flex-col">
      {/* Clean 3-Zone Responsive Top Bar */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-3 sm:gap-8">
          <a
            href="#gerbang"
            onClick={(e) => {
              e.preventDefault();
              setShowGuide(false);
            }}
            className="flex items-center gap-2 sm:gap-2.5 text-sm sm:text-base font-extrabold tracking-tight text-[#0B1F3A] whitespace-nowrap shrink-0"
          >
            <BrandMark size="xs" />
            <span>UJIAN LOCK SMESA</span>
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600">
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className={`hover:text-[#0B1F3A] transition-colors whitespace-nowrap shrink-0 ${
                !showGuide ? 'text-[#0B1F3A] font-semibold' : ''
              }`}
            >
              Gerbang Siswa
            </button>
            <button
              type="button"
              onClick={() => setShowGuide(true)}
              className={`hover:text-[#0B1F3A] transition-colors whitespace-nowrap shrink-0 ${
                showGuide ? 'text-[#0B1F3A] font-semibold' : ''
              }`}
            >
              Panduan Siswa
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowGuide((prev) => !prev)}
              className="md:hidden min-h-[40px] px-3 py-1.5 text-xs font-semibold text-slate-700 border border-slate-300 rounded-lg whitespace-nowrap"
            >
              {showGuide ? 'Gerbang' : 'Panduan'}
            </button>
            <button
              type="button"
              onClick={onOpenStaffLogin}
              className="min-h-[40px] px-3.5 sm:px-4 py-2 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-blue-900 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Portal Pengawas
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-5 sm:py-10">
        {showGuide ? (
          <div className="max-w-3xl mx-auto bg-white border border-slate-200 rounded-2xl p-5 sm:p-8 space-y-6">
            <div className="space-y-1">
              <h1 className="text-xl sm:text-2xl font-bold text-[#0B1F3A]">
                Panduan Mudah Mengikuti Ujian
              </h1>
              <p className="text-xs sm:text-sm text-slate-600">
                SMK Negeri 1 Jember — Ujian Tertib · Data Terpantau · Integritas Terjaga
              </p>
            </div>
            <div className="space-y-4 text-sm text-slate-700 leading-relaxed">
              <p>
                <strong>1. Isi NIS & Token:</strong> Masukkan Nomor Induk Siswa (NIS) dan Token Ujian dari
                pengawas. Jika ada lebih dari satu ujian aktif, pilih mata pelajaran yang sesuai.
              </p>
              <p>
                <strong>2. Kunci Layar Penuh:</strong> Tekan <strong>KUNCI LAYAR & MULAI UJIAN</strong>.
                Tampilan otomatis menyesuaikan layar HP, Tablet, Chromebook, maupun Komputer tanpa link keluar.
              </p>
              <p>
                <strong>3. Fokus & Bebas Kecurangan:</strong> Jangan mengambil screenshot, menyalin teks,
                membuka split-screen, atau berpindah aplikasi. Setiap percobaan kecurangan langsung tercatat
                dengan watermark identitas siswa dan peringatan tegas.
              </p>
              <p>
                <strong>4. Jika Sesi Terkunci:</strong> Segera lapor ke pengawas ruang atau admin agar menekan
                tombol <strong>Buka Kunci</strong>. Layar Anda akan terbuka otomatis dan langsung dapat
                melanjutkan ujian tanpa perlu memasukkan token baru.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full sm:w-auto min-h-[48px] px-5 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition-colors"
            >
              Kembali ke Gerbang Ujian
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-8 items-stretch">
            {/* Student Gate Form — FIRST on Mobile HP (order-1), Right Column on Desktop (lg:order-2) */}
            <div
              ref={gateFormRef}
              className="order-1 lg:order-2 lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 sm:p-8 flex flex-col justify-center shadow-xs"
            >
              <div className="flex items-center gap-3 lg:hidden pb-4 mb-4 border-b border-slate-100">
                <BrandMark size="sm" />
                <div>
                  <div className="text-[11px] font-bold text-blue-700 tracking-wide">
                    SMK Negeri 1 Jember
                  </div>
                  <div className="text-base font-extrabold text-[#0B1F3A]">UJIAN LOCK SMESA</div>
                </div>
              </div>

              {/* Quick 3-Step Flow Hint */}
              <div className="flex items-center gap-2 text-[11px] font-medium text-slate-500 mb-3">
                <span className="font-bold text-[#1D4ED8]">1. NIS & Token</span>
                <span aria-hidden="true">→</span>
                <span>2. Kunci Layar</span>
                <span aria-hidden="true">→</span>
                <span>3. Kerjakan Soal</span>
              </div>

              <div className="space-y-1 mb-5">
                <h2 className="text-lg sm:text-xl font-bold text-slate-900">Masuk Ruang Ujian</h2>
                <p className="text-xs sm:text-sm text-slate-600">
                  Masukkan NIS dan Token dari pengawas untuk mulai ujian.
                </p>
              </div>

              {error && (
                <div className="mb-4 p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-semibold leading-relaxed">
                  {error}
                </div>
              )}

              <form onSubmit={handleValidateToken} className="space-y-4">
                {activePublicExams.length === 1 && (
                  <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-200 text-xs">
                    <div className="font-bold text-[#0B1F3A]">{activePublicExams[0].nama_ujian}</div>
                    <div className="text-slate-600 mt-0.5">
                      {activePublicExams[0].mata_pelajaran} · {activePublicExams[0].kelas} ·{' '}
                      {activePublicExams[0].durasi} menit
                    </div>
                  </div>
                )}

                {activePublicExams.length > 1 && (
                  <div>
                    <label
                      htmlFor="student-exam-select"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      Pilih Ujian / Mata Pelajaran Aktif
                    </label>
                    <select
                      id="student-exam-select"
                      value={selectedExamId}
                      onChange={(e) => setSelectedExamId(e.target.value)}
                      className="w-full min-h-[48px] px-3.5 py-2.5 text-base sm:text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                    >
                      <option value="">Otomatis sesuai token / kelas</option>
                      {activePublicExams.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          {ex.mata_pelajaran} — {ex.nama_ujian} ({ex.kelas})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label htmlFor="student-nis" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Nomor Induk Siswa (NIS)
                  </label>
                  <input
                    id="student-nis"
                    type="text"
                    inputMode="numeric"
                    autoComplete="username"
                    required
                    value={nis}
                    onChange={(e) => setNis(e.target.value)}
                    placeholder="Contoh: 2024001"
                    className="w-full min-h-[48px] px-4 py-3 text-base sm:text-sm font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="student-token"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Token Ujian / Token Buka Kunci
                  </label>
                  <input
                    id="student-token"
                    type="text"
                    autoComplete="off"
                    required
                    value={tokenCode}
                    onChange={(e) => setTokenCode(e.target.value.replace(/\s+/g, '').toUpperCase())}
                    placeholder="Contoh: K7M4P9 (maks. 6 karakter)"
                    className="w-full min-h-[48px] px-4 py-3 text-base sm:text-sm font-mono uppercase tracking-wider border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full min-h-[50px] py-3 px-4 rounded-xl bg-blue-700 hover:bg-blue-800 active:bg-blue-900 disabled:opacity-50 text-white text-sm font-bold transition-colors flex items-center justify-center gap-2"
                >
                  <span>{submitting ? 'Memvalidasi Token...' : 'MULAI UJIAN'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>

              <div className="mt-5 pt-4 border-t border-slate-100 space-y-1.5 text-xs text-slate-500">
                <p className="inline-flex items-center gap-1.5 text-slate-600 font-medium">
                  <Smartphone className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                  <span>Responsif di HP Android/iOS, Tablet, Chromebook, & PC</span>
                </p>
                <p>Dilengkapi kunci layar penuh, proteksi anti-screenshot, & verifikasi token server.</p>
              </div>
            </div>

            {/* Institutional Context & Schedule — SECOND on Mobile (order-2), Left Column on Desktop (lg:order-1) */}
            <div className="order-2 lg:order-1 lg:col-span-7 flex flex-col justify-between bg-[#0B1F3A] text-white rounded-2xl p-6 sm:p-8 lg:p-10">
              <div className="space-y-5 sm:space-y-6">
                <div className="hidden lg:flex items-center gap-4">
                  <BrandMark size="lg" />
                  <div>
                    <div className="text-xs font-semibold tracking-wide text-blue-300">
                      SMK Negeri 1 Jember
                    </div>
                    <h1 className="text-2xl lg:text-3xl font-extrabold tracking-tight text-white mt-0.5">
                      UJIAN LOCK SMESA
                    </h1>
                    <p className="text-xs text-blue-200 mt-1">
                      Ujian Tertib · Data Terpantau · Integritas Terjaga
                    </p>
                  </div>
                </div>

                <p className="text-xs sm:text-sm text-blue-100 leading-relaxed max-w-xl">
                  Portal ujian daring resmi SMK Negeri 1 Jember dengan layar penuh terkunci, proteksi
                  anti-screenshot dan watermark identitas, blokir salin/split-screen/tab ganda, serta
                  pengawasan realtime.
                </p>

                {/* Active Exams Schedule — tap any active exam to pre-select */}
                <div className="pt-4 border-t border-white/15 space-y-3">
                  <h2 className="text-xs font-semibold text-blue-200">Jadwal Ujian Hari Ini</h2>
                  {publicExams.length === 0 ? (
                    <p className="text-sm text-blue-200/80">
                      Belum ada ujian aktif yang dijadwalkan saat ini.
                    </p>
                  ) : (
                    <div className="divide-y divide-white/10">
                      {publicExams.map((ex) => {
                        const isActive = ex.status === 'AKTIF';
                        const isPicked = selectedExamId === ex.id;
                        return (
                          <div
                            key={ex.id}
                            className="py-3 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-white truncate">
                                {ex.nama_ujian}
                              </div>
                              <div className="text-xs text-blue-200 mt-0.5">
                                {ex.mata_pelajaran} · {ex.kelas} · {ex.jam_mulai}–{ex.jam_selesai} WIB ·{' '}
                                {ex.durasi} menit
                              </div>
                            </div>
                            {isActive && activePublicExams.length > 1 ? (
                              <button
                                type="button"
                                onClick={() => handleQuickSelectExam(ex.id)}
                                className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-semibold shrink-0 transition-colors ${
                                  isPicked
                                    ? 'bg-emerald-500 text-white'
                                    : 'bg-white/10 hover:bg-white/20 text-emerald-300'
                                }`}
                              >
                                {isPicked ? 'Dipilih' : 'Pilih'}
                              </button>
                            ) : (
                              <span
                                className={`text-xs font-semibold shrink-0 ${
                                  isActive ? 'text-emerald-300' : 'text-blue-200'
                                }`}
                              >
                                {isActive ? 'Dibuka' : 'Terjadwal'}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-5 mt-5 border-t border-white/15 text-xs text-blue-200/90 flex items-start gap-2 leading-relaxed">
                <ShieldCheck className="w-4 h-4 text-blue-300 shrink-0 mt-0.5" />
                <span>
                  Layar otomatis terkunci selama ujian. Pelanggaran (pindah tab/aplikasi, screenshot/cetak layar,
                  dan berusaha keluar-masuk ujian) tercatat realtime di server dan dapat dikunci langsung oleh
                  pengawas.
                </span>
              </div>
            </div>
          </div>
        )}
      </main>

      <footer className="border-t border-slate-200 bg-white py-4 px-4 sm:px-6 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-1.5 text-xs text-slate-500 text-center sm:text-left">
          <span>© {new Date().getFullYear()} SMK Negeri 1 Jember — UJIAN LOCK SMESA</span>
          <span>Ujian Tertib · Data Terpantau · Integritas Terjaga</span>
        </div>
      </footer>
    </div>
  );
}
