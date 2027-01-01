import type { RemoteTransportClient, TransportSnapshot } from "./protocol";

export type WebRtcListenPhase =
  | "idle"
  | "connecting"
  | "live"
  | "blocked"
  | "error";

export interface WebRtcListenStatus {
  active: boolean;
  phase: WebRtcListenPhase;
  message: string;
  airplayWireless: boolean;
  airplayAvailable: boolean;
  hasVideo: boolean;
}

export interface WebRtcListenOptions {
  onStatusChange?: (status: WebRtcListenStatus) => void;
}

export interface WebRtcListenController {
  start(): void;
  stop(sendStop?: boolean, finalMsg?: string): void;
  toggle(): void;
  resumeAudio(): void;
  showAirPlayPicker(): { ok: boolean; reason?: string };
  getStatus(): WebRtcListenStatus;
  onStatusChange(cb: (status: WebRtcListenStatus) => void): () => void;
  getAnalyserNode(): AnalyserNode | null;
  getVideoElement(): HTMLVideoElement;
  getAudioElement(): HTMLAudioElement;
  destroy(): void;
}

interface SafariAudioSession {
  type: string;
}

interface NavigatorWithAudioSession extends Navigator {
  audioSession?: SafariAudioSession;
}

interface WebKitAirPlayVideoElement extends HTMLVideoElement {
  webkitShowPlaybackTargetPicker?: () => void;
  webkitCurrentPlaybackTargetIsWireless?: boolean;
}

interface WindowWithWebkitAudio extends Window {
  webkitAudioContext?: typeof AudioContext;
}

function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  if (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) {
    return true;
  }
  return false;
}

function generateListenerId(): string {
  return (
    Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
  );
}

export function createWebRtcListenController(
  transport: RemoteTransportClient,
  opts: WebRtcListenOptions = {}
): WebRtcListenController {
  // Dedicated audio element for local phone playback (iOS plays this even when studio tab is backgrounded)
  const listenAudio = document.createElement("audio");
  listenAudio.setAttribute("playsinline", "");
  listenAudio.style.display = "none";

  // Video element: muted visual preview + AirPlay carrier (unmuted on AirPlay wireless target)
  const listenVideo = document.createElement("video") as WebKitAirPlayVideoElement;
  listenVideo.className = "listen-video-preview";
  listenVideo.setAttribute("playsinline", "");
  listenVideo.setAttribute("webkit-playsinline", "");
  listenVideo.setAttribute("x-webkit-airplay", "allow");
  listenVideo.muted = true;
  listenVideo.autoplay = true;
  listenVideo.controls = true;

  // Keep audio element attached to document body so iOS Safari allows playback
  if (typeof document !== "undefined" && document.body) {
    document.body.appendChild(listenAudio);
  }

  let listenActive = false;
  let listenStream: MediaStream | null = null;
  let audioOnlyStream: MediaStream | null = null;
  let listenerId: string | null = null;
  let listenPc: RTCPeerConnection | null = null;
  let pendingListenIce: RTCIceCandidateInit[] = [];
  let listenAnswerTimeout: number | null = null;
  let audioPlayBlocked = false;
  let airplayWireless = false;
  let hasVideo = false;
  let phase: WebRtcListenPhase = "idle";
  let statusMessage = "";
  let wasDisconnected = false;

  // Optional non-iOS WebAudio analyser
  let analyserCtx: AudioContext | null = null;
  let analyserNode: AnalyserNode | null = null;
  let analyserSource: MediaStreamAudioSourceNode | null = null;

  const listeners = new Set<(status: WebRtcListenStatus) => void>();
  if (opts.onStatusChange) {
    listeners.add(opts.onStatusChange);
  }

  function isAirPlaySupported(): boolean {
    return typeof listenVideo.webkitShowPlaybackTargetPicker === "function";
  }

  function getStatus(): WebRtcListenStatus {
    return {
      active: listenActive,
      phase,
      message: statusMessage,
      airplayWireless,
      airplayAvailable: isAirPlaySupported(),
      hasVideo,
    };
  }

  function emitStatus(): void {
    const snap = getStatus();
    for (const cb of listeners) {
      try {
        cb(snap);
      } catch {
        // ignore subscriber errors
      }
    }
  }

  function setStatus(nextPhase: WebRtcListenPhase, message: string): void {
    phase = nextPhase;
    statusMessage = message;
    emitStatus();
  }

  function cleanupAnalyser(): void {
    if (analyserSource) {
      try {
        analyserSource.disconnect();
      } catch {
        // ignore
      }
      analyserSource = null;
    }
    analyserNode = null;
    if (analyserCtx) {
      try {
        void analyserCtx.close();
      } catch {
        // ignore
      }
      analyserCtx = null;
    }
  }

  function attachAnalyserIfSafe(stream: MediaStream): void {
    // Never attach WebAudio MediaStreamSource on iOS Safari — it can silence <audio> playback
    if (isIosDevice()) return;
    if (stream.getAudioTracks().length === 0) return;
    try {
      cleanupAnalyser();
      const AudioCtx =
        window.AudioContext ||
        (window as WindowWithWebkitAudio).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.75;
      src.connect(analyser);
      // Intentionally do NOT connect analyser to ctx.destination to avoid double audio
      analyserCtx = ctx;
      analyserSource = src;
      analyserNode = analyser;
    } catch {
      cleanupAnalyser();
    }
  }

  function sendPhoneSignal(
    type: string,
    extra?: Record<string, unknown>
  ): void {
    const body: Record<string, unknown> = {
      to: "studio",
      type,
      ...(extra ?? {}),
    };
    void transport.postRaw(body);
  }

  // Synchronously unlock the audio element and set iOS audio session during the user gesture.
  function unlockAudioElement(): void {
    const nav = navigator as NavigatorWithAudioSession;
    if (nav.audioSession) {
      try {
        nav.audioSession.type = "playback";
      } catch {
        // ignore
      }
    }
    listenAudio.muted = false;
    listenAudio.srcObject = new MediaStream();
    try {
      const primingPromise = listenAudio.play();
      if (primingPromise) {
        primingPromise.catch(() => {});
      }
    } catch {
      // ignore
    }
  }

  function resumeAudio(): void {
    if (!listenAudio.srcObject) return;
    listenAudio.muted = airplayWireless;
    listenAudio
      .play()
      .then(() => {
        audioPlayBlocked = false;
        if (listenActive) {
          setStatus("live", "● Live");
        }
      })
      .catch(() => {});
  }

  function stop(sendStop = true, finalMsg?: string): void {
    if (listenAnswerTimeout !== null) {
      window.clearTimeout(listenAnswerTimeout);
      listenAnswerTimeout = null;
    }
    if (listenPc) {
      listenPc.ontrack = null;
      listenPc.onicecandidate = null;
      listenPc.onconnectionstatechange = null;
      listenPc.close();
      listenPc = null;
    }
    if (sendStop && listenerId) {
      sendPhoneSignal("phone-stop", { listenerId });
    }
    cleanupAnalyser();

    listenAudio.pause();
    listenAudio.srcObject = null;
    listenVideo.pause();
    listenVideo.srcObject = null;
    listenVideo.muted = true;
    listenVideo.style.display = "none";

    listenStream = null;
    audioOnlyStream = null;
    audioPlayBlocked = false;
    airplayWireless = false;
    hasVideo = false;
    pendingListenIce = [];
    listenActive = false;
    listenerId = null;

    if (finalMsg !== undefined) {
      setStatus(finalMsg ? "error" : "idle", finalMsg);
    } else if (sendStop) {
      setStatus("idle", "");
    } else {
      // Preserve error message set by caller, only update active flag
      emitStatus();
    }
  }

  function startInternal(): void {
    if (listenPc) {
      listenPc.ontrack = null;
      listenPc.onicecandidate = null;
      listenPc.onconnectionstatechange = null;
      listenPc.close();
      listenPc = null;
    }
    if (listenAnswerTimeout !== null) {
      window.clearTimeout(listenAnswerTimeout);
      listenAnswerTimeout = null;
    }
    cleanupAnalyser();

    pendingListenIce = [];
    audioPlayBlocked = false;
    hasVideo = false;
    listenActive = true;
    listenStream = new MediaStream();
    audioOnlyStream = new MediaStream();
    listenerId = generateListenerId();

    setStatus("connecting", "Connecting...");

    const pc = new RTCPeerConnection({ iceServers: [] });
    listenPc = pc;
    const currentId = listenerId;
    const currentAudioStream = audioOnlyStream;
    const currentListenStream = listenStream;

    pc.ontrack = (evt: RTCTrackEvent): void => {
      if (pc !== listenPc) return;
      const track = evt.track;
      currentListenStream.addTrack(track);

      if (track.kind === "audio") {
        currentAudioStream.addTrack(track);
        listenAudio.srcObject = currentAudioStream;
        listenAudio.muted = airplayWireless;
        attachAnalyserIfSafe(currentAudioStream);

        listenAudio
          .play()
          .then(() => {
            if (pc !== listenPc) return;
            audioPlayBlocked = false;
            if (phase !== "blocked") {
              setStatus("live", "● Live");
            }
          })
          .catch(() => {
            if (pc !== listenPc) return;
            audioPlayBlocked = true;
            setStatus("blocked", "Tap here to hear audio");
          });

        // Re-set video srcObject if already attached so the stream includes audio for AirPlay
        if (listenVideo.srcObject) {
          listenVideo.srcObject = currentListenStream;
          listenVideo.muted = !airplayWireless;
        }
      } else if (track.kind === "video") {
        hasVideo = true;
        listenVideo.srcObject = currentListenStream;
        listenVideo.muted = !airplayWireless;
        listenVideo.style.display = "block";
        listenVideo.play().catch(() => {});
        emitStatus();
      }
    };

    pc.onicecandidate = (evt: RTCPeerConnectionIceEvent): void => {
      if (pc !== listenPc || !currentId) return;
      if (evt.candidate) {
        sendPhoneSignal("phone-ice", {
          listenerId: currentId,
          candidate: evt.candidate,
        });
      }
    };

    pc.onconnectionstatechange = (): void => {
      if (pc !== listenPc) return;
      const state = pc.connectionState;
      if (state === "connected") {
        if (!audioPlayBlocked) {
          setStatus("live", "● Live");
        }
      } else if (state === "failed") {
        setStatus("error", "Connection failed — tap Listen to retry");
        stop(false);
      }
    };

    listenAnswerTimeout = window.setTimeout(() => {
      if (pc === listenPc && listenActive) {
        setStatus(
          "error",
          "No answer from studio — is the studio page open on the PC?"
        );
        stop(false);
      }
    }, 8000);

    sendPhoneSignal("phone-listen", { listenerId: currentId });
  }

  function start(): void {
    unlockAudioElement();
    startInternal();
  }

  function toggle(): void {
    if (listenActive) {
      stop(true);
    } else {
      start();
    }
  }

  function showAirPlayPicker(): { ok: boolean; reason?: string } {
    if (!listenActive) {
      return { ok: false, reason: "Tap Listen on Phone first" };
    }
    if (typeof listenVideo.webkitShowPlaybackTargetPicker === "function") {
      listenVideo.webkitShowPlaybackTargetPicker();
      return { ok: true };
    }
    return { ok: false, reason: "AirPlay requires Safari on iPhone/iPad" };
  }

  // Handle incoming WebRTC signaling from studio via RemoteTransportClient
  const unsubRtc = transport.onRtcSignal((msg: Record<string, unknown>) => {
    const type = typeof msg.type === "string" ? msg.type : "";
    const msgListenerId =
      typeof msg.listenerId === "string" ? msg.listenerId : null;

    if (
      type === "phone-offer" &&
      msgListenerId === listenerId &&
      listenPc &&
      msg.sdp &&
      typeof msg.sdp === "object"
    ) {
      if (listenAnswerTimeout !== null) {
        window.clearTimeout(listenAnswerTimeout);
        listenAnswerTimeout = null;
      }
      const offerPc = listenPc;
      const offerId = msgListenerId;
      const offerSdp = msg.sdp as RTCSessionDescriptionInit;

      offerPc
        .setRemoteDescription(new RTCSessionDescription(offerSdp))
        .then(() => {
          if (offerPc !== listenPc) return null;
          return offerPc.createAnswer();
        })
        .then((answer) => {
          if (!answer || offerPc !== listenPc) return;
          return offerPc.setLocalDescription(answer);
        })
        .then(() => {
          if (offerPc !== listenPc || !offerId) return;
          sendPhoneSignal("phone-answer", {
            listenerId: offerId,
            sdp: offerPc.localDescription,
          });
          const queuedIce = pendingListenIce.splice(0);
          for (const candidate of queuedIce) {
            if (listenPc) {
              listenPc
                .addIceCandidate(new RTCIceCandidate(candidate))
                .catch(() => {});
            }
          }
        })
        .catch(() => {
          if (offerPc === listenPc) {
            setStatus("error", "WebRTC negotiation failed");
          }
        });
      return;
    }

    if (
      type === "phone-ice" &&
      msgListenerId === listenerId &&
      listenPc &&
      msg.candidate &&
      typeof msg.candidate === "object"
    ) {
      const candidateInit = msg.candidate as RTCIceCandidateInit;
      if (listenPc.remoteDescription) {
        listenPc
          .addIceCandidate(new RTCIceCandidate(candidateInit))
          .catch(() => {});
      } else {
        pendingListenIce.push(candidateInit);
      }
      return;
    }

    if (type === "phone-unavailable" && msgListenerId === listenerId) {
      const reason =
        typeof msg.reason === "string" && msg.reason
          ? msg.reason
          : "Studio audio not ready — try again in a moment";
      setStatus("error", reason);
      stop(false);
    }
  });

  // Auto-renegotiate if transport reconnects while listening
  const unsubConn = transport.onConnection((snap: TransportSnapshot) => {
    if (snap.status === "disconnected" || snap.status === "reconnecting") {
      wasDisconnected = true;
    } else if (snap.status === "connected" && wasDisconnected) {
      wasDisconnected = false;
      if (listenActive) {
        startInternal();
      }
    }
  });

  // AirPlay wireless state change: unmute video (carries audio to Apple TV) and mute local audio element
  const onAirPlayWirelessChange = (): void => {
    airplayWireless = Boolean(
      listenVideo.webkitCurrentPlaybackTargetIsWireless
    );
    listenVideo.muted = !airplayWireless;
    listenAudio.muted = airplayWireless;
    emitStatus();
  };
  listenVideo.addEventListener(
    "webkitcurrentplaybacktargetiswirelesschanged",
    onAirPlayWirelessChange
  );

  // Clicking the video preview also tries to resume blocked audio
  const onVideoClick = (): void => {
    if (audioPlayBlocked && listenActive) {
      resumeAudio();
    }
  };
  listenVideo.addEventListener("click", onVideoClick);

  // Clean up studio listener session on pagehide via sendBeacon
  const onPageHide = (): void => {
    if (!listenerId) return;
    const body = JSON.stringify({
      to: "studio",
      type: "phone-stop",
      listenerId,
    });
    if (typeof navigator.sendBeacon === "function") {
      navigator.sendBeacon(
        "/api/rtc/send",
        new Blob([body], { type: "application/json" })
      );
    }
  };
  window.addEventListener("pagehide", onPageHide);

  return {
    start,
    stop,
    toggle,
    resumeAudio,
    showAirPlayPicker,
    getStatus,
    onStatusChange(cb: (status: WebRtcListenStatus) => void): () => void {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    getAnalyserNode: () => analyserNode,
    getVideoElement: () => listenVideo,
    getAudioElement: () => listenAudio,
    destroy(): void {
      stop(true);
      unsubRtc();
      unsubConn();
      listenVideo.removeEventListener(
        "webkitcurrentplaybacktargetiswirelesschanged",
        onAirPlayWirelessChange
      );
      listenVideo.removeEventListener("click", onVideoClick);
      window.removeEventListener("pagehide", onPageHide);
      listenAudio.remove();
      listenVideo.remove();
      listeners.clear();
    },
  };
}
