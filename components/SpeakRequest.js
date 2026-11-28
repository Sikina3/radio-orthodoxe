"use client";
import { useState, useEffect, useRef, useEffectEvent } from "react";
import { Mic, MicOff, Phone, PhoneOff, Hand } from "lucide-react";
import styles from "./SpeakRequest.module.css";
import { io } from "socket.io-client";
import { AUDIO_SOCKET_OPTIONS, createRadioContext, createCapture, sendAudio } from "@/lib/radio-audio";

export default function SpeakRequest() {
  const socketRef = useRef(null);
  const [isLive, setIsLive] = useState(false);
  const [status, setStatus] = useState("idle"); // idle | form | pending | on-air | rejected | busy
  const [name, setName] = useState("");
  const [isMuted, setIsMuted] = useState(false);
  const isMutedRef = useRef(false);
  const audioContextRef = useRef(null);
  const processorRef = useRef(null);
  const streamRef = useRef(null);
  const generationRef = useRef(0);
  const [audioError, setAudioError] = useState("");
  const onAccepted = useEffectEvent(() => startCapture(socketRef.current));

  // Sync isMuted state
  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    const socket = io(AUDIO_SOCKET_OPTIONS);
    socketRef.current = socket;

    socket.on("disconnect", () => {
      stopCapture();
      setIsLive(false);
      setStatus("idle");
    });

    socket.on("live-status", (liveStatus) => {
      setIsLive(liveStatus);
      if (!liveStatus) {
        stopCapture();
        setStatus("idle");
      }
    });

    socket.on("speak-request-status", (s) => {
      if (s === "pending") setStatus("pending");
      if (s === "busy") { stopCapture(); setStatus("busy"); }
    });

    socket.on("speak-request-accepted", () => {
      onAccepted();
    });

    socket.on("speak-request-rejected", () => {
      stopCapture();
      setStatus("rejected");
      setTimeout(() => setStatus("idle"), 3500);
    });

    socket.on("speak-session-ended", () => {
      stopCapture();
      setStatus("idle");
    });

    return () => {
      stopCapture();
      socket.disconnect();
    };
  }, []);

  const startCapture = async (socket) => {
    const generation = ++generationRef.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (generation !== generationRef.current || !socket.connected) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      streamRef.current = stream;

      const audioContext = audioContextRef.current;
      if (!audioContext || audioContext.state !== "running") throw new Error("Touchez Appeler à nouveau pour autoriser le microphone.");

      const source = audioContext.createMediaStreamSource(stream);
      const capture = await createCapture(audioContext, source, pcm => {
        if (generation === generationRef.current && !isMutedRef.current) sendAudio(socket, "listener-audio", pcm);
      });
      if (generation !== generationRef.current) { capture.stop(); return; }
      processorRef.current = capture;
      setStatus("on-air");
    } catch (err) {
      if (generation !== generationRef.current) return;
      console.error("Failed to access microphone", err);
      stopCapture();
      if (socket.connected) socket.emit("listener-hang-up");
      setStatus("idle");
      setAudioError(err.message || "Impossible d'accéder au micro. Vérifiez vos autorisations.");
    }
  };

  const stopCapture = () => {
    generationRef.current++;
    processorRef.current?.stop();
    if (audioContextRef.current) {
      void audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    processorRef.current = null;
  };

  const handleRequest = async (e) => {
    e.preventDefault();
    if (!name.trim() || !socketRef.current) return;
    
    stopCapture();
    const generation = generationRef.current;
    try {
      setAudioError("");
      const context = createRadioContext();
      audioContextRef.current = context;
      await context.resume();
      if (generation !== generationRef.current) return;
      if (!socketRef.current?.connected) throw new Error("Connexion au serveur interrompue.");
      socketRef.current.emit("request-to-speak", { name: name.trim() });
    } catch (err) {
      if (generation !== generationRef.current) return;
      stopCapture();
      setAudioError(err.message);
    }
  };

  const cancelRequest = () => {
    stopCapture();
    if (socketRef.current) {
      socketRef.current.emit("cancel-speak-request");
      // Acceptance may race with cancellation while microphone access is pending.
      socketRef.current.emit("listener-hang-up");
    }
    setStatus("idle");
  };

  const hangUp = () => {
    if (socketRef.current) socketRef.current.emit("listener-hang-up");
    stopCapture();
    setStatus("idle");
  };

  if (!isLive) return null;

  return (
    <div className={styles.container}>
      {audioError && <p role="alert">{audioError}</p>}
      {status === "idle" && (
        <button className={styles.speakBtn} onClick={() => setStatus("form")}>
          <Hand className={styles.icon} />
          Demander la Parole
        </button>
      )}

      {status === "form" && (
        <form className={styles.form} onSubmit={handleRequest}>
          <p>Entrez votre nom pour que l&apos;animateur puisse vous présenter à l&apos;antenne.</p>
          <input
            type="text"
            placeholder="Votre Prénom"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            autoFocus
          />
          <div className={styles.formActions}>
            <button type="submit" className={styles.submitBtn}>
              <Phone size={18} /> Appeler
            </button>
            <button type="button" className={styles.cancelBtn} onClick={() => setStatus("idle")}>
              Annuler
            </button>
          </div>
        </form>
      )}

      {status === "pending" && (
        <div className={styles.pendingBox}>
          <div className={styles.pulseDot} />
          <p>En attente de l&apos;animateur...</p>
          <button className={styles.cancelBtn} onClick={cancelRequest}>
            Annuler la demande
          </button>
        </div>
      )}

      {status === "busy" && (
        <div className={styles.busyBox}>
          <p>Quelqu&apos;un est déjà à l&apos;antenne.</p>
          <button className={styles.cancelBtn} onClick={() => setStatus("idle")}>
            Réessayer plus tard
          </button>
        </div>
      )}

      {status === "on-air" && (
        <div className={styles.onAirBox}>
          <div className={styles.onAirHeader}>
            <div className={styles.onAirDot} />
            <span>VOUS ÊTES EN ANTENNE</span>
          </div>
          <div className={styles.onAirControls}>
            <button
              className={`${styles.muteBtn} ${isMuted ? styles.muted : ""}`}
              onClick={() => setIsMuted(!isMuted)}
            >
              {isMuted ? <MicOff /> : <Mic />}
            </button>
            <button className={styles.hangUpBtn} onClick={hangUp}>
              <PhoneOff /> Raccrocher
            </button>
          </div>
        </div>
      )}

      {status === "rejected" && (
        <div className={styles.rejectedBox}>
          L&apos;animateur ne peut pas vous prendre à l&apos;antenne pour le moment.
        </div>
      )}
    </div>
  );
}
