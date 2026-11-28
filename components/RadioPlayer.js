"use client";
import { useState, useEffect, useRef } from "react";
import { Play, Pause, Volume2, VolumeX } from "lucide-react";
import styles from "./RadioPlayer.module.css";
import { motion } from "framer-motion";
import { io } from "socket.io-client";
import { AUDIO_SOCKET_OPTIONS, createRadioContext, createPlayback } from "@/lib/radio-audio";

export default function RadioPlayer({ currentShow }) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLive, setIsLive] = useState(false);
  const [volume, setVolume] = useState(0.8);
  const [isMuted, setIsMuted] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [error, setError] = useState("");
  const [activeSpeakerName, setActiveSpeakerName] = useState(null);
  const audioRef = useRef(null);
  const wantedRef = useRef(false);
  const liveRef = useRef(false);
  const generationRef = useRef(0);
  const levelRef = useRef(0.8);

  useEffect(() => {
    levelRef.current = isMuted ? 0 : volume;
    audioRef.current?.main?.volume(levelRef.current);
    audioRef.current?.guest?.volume(levelRef.current);
  }, [volume, isMuted]);

  useEffect(() => {
    const socket = io(AUDIO_SOCKET_OPTIONS);
    const reset = () => {
      audioRef.current?.main?.reset();
      audioRef.current?.guest?.reset();
      setIsBuffering(wantedRef.current);
    };
    socket.on("live-status", live => {
      liveRef.current = live;
      setIsLive(live);
      reset();
      if (!live) setActiveSpeakerName(null);
    });
    socket.on("disconnect", () => {
      liveRef.current = false;
      setIsLive(false);
      setActiveSpeakerName(null);
      reset();
    });
    socket.on("audio-stream", data => {
      if (wantedRef.current && liveRef.current) audioRef.current?.main?.push(data);
    });
    socket.on("listener-audio-stream", data => {
      if (wantedRef.current && liveRef.current) audioRef.current?.guest?.push(data);
    });
    socket.on("speaker-on-air", ({ name }) => {
      audioRef.current?.guest?.reset();
      setActiveSpeakerName(name);
    });
    socket.on("speaker-off-air", () => {
      audioRef.current?.guest?.reset();
      setActiveSpeakerName(null);
    });
    const generation = generationRef;
    return () => {
      socket.disconnect();
      generation.current++;
      wantedRef.current = false;
      const audio = audioRef.current;
      audioRef.current = null;
      audio?.main?.stop();
      audio?.guest?.stop();
      if (audio) { audio.context.onstatechange = null; void audio.context.close().catch(() => {}); }
    };
  }, []);

  const togglePlay = async () => {
    const previous = audioRef.current;
    // A browser interruption needs a new user gesture, not a silent failure.
    if (wantedRef.current && previous?.context.state !== "running") {
      try {
        await previous?.context.resume();
        setError("");
      } catch { setError("Touchez Lecture pour réactiver le son."); }
      return;
    }
    if (wantedRef.current) {
      wantedRef.current = false;
      generationRef.current++;
      audioRef.current = null;
      previous?.main?.stop();
      previous?.guest?.stop();
      if (previous) { previous.context.onstatechange = null; void previous.context.close().catch(() => {}); }
      setIsPlaying(false);
      setIsBuffering(false);
      setError("");
      return;
    }
    if (!liveRef.current) { setError("La radio est actuellement hors ligne."); return; }
    const generation = ++generationRef.current;
    wantedRef.current = true;
    setIsPlaying(true);
    setIsBuffering(true);
    setError("");
    try {
      // Construct AND resume synchronously from the click, before loading modules.
      const context = createRadioContext();
      const audio = { context };
      audioRef.current = audio;
      const resumed = context.resume();
      audio.main = await createPlayback(context, buffering => {
        if (generation === generationRef.current && wantedRef.current) setIsBuffering(buffering);
      });
      audio.guest = await createPlayback(context);
      await resumed;
      if (generation !== generationRef.current) {
        audio.main.stop(); audio.guest.stop();
        if (context.state !== "closed") await context.close();
        return;
      }
      audio.main.volume(levelRef.current);
      audio.guest.volume(levelRef.current);
      context.onstatechange = () => {
        if (context.state !== "running" && wantedRef.current) {
          audio.main.reset(); audio.guest.reset();
          setError("Son suspendu. Touchez Lecture pour le reprendre.");
        } else if (context.state === "running") setError("");
      };
    } catch (err) {
      if (generation !== generationRef.current) return;
      const audio = audioRef.current;
      audioRef.current = null;
      audio?.main?.stop(); audio?.guest?.stop();
      if (audio && audio.context.state !== "closed") void audio.context.close().catch(() => {});
      wantedRef.current = false;
      setIsPlaying(false);
      setIsBuffering(false);
      setError(err.message || "Impossible de lancer le son. Réessayez.");
    }
  };

  const toggleMute = () => setIsMuted(value => !value);

  return (
    <div className={`${styles.playerContainer} glass`}>
      <div className={styles.info}>
        <div className={isLive ? "live-indicator" : styles.offlineIndicator}>
          <div className={isLive ? "live-dot" : styles.offlineDot}></div>
          <span role="status">{isLive ? (isBuffering ? "Connexion audio..." : "En Direct") : "Hors Ligne"}</span>
        </div>
        <h3 className={styles.title}>{isLive ? currentShow : "RTO"}</h3>
        <p className={styles.subtitle}>
          {isLive ? "En direct de la Cathédrale" : "La Voix de la Foi"}
        </p>
        {activeSpeakerName && (
          <div className={styles.speakerIndicator}>
            <div className={styles.speakerDot} />
            <span>{activeSpeakerName} à l&apos;antenne</span>
          </div>
        )}
      </div>

      {error && <p role="alert">{error}</p>}
      <div className={styles.controls}>
        <button className={styles.playBtn} onClick={togglePlay} aria-label={error ? "Reprendre le son" : isPlaying ? "Mettre en pause" : "Écouter le direct"}>
          {isPlaying ? (
            <Pause fill="currentColor" />
          ) : (
            <Play fill="currentColor" />
          )}
        </button>

        <div className={styles.volumeContainer}>
          <button onClick={toggleMute}>
            {isMuted || volume === 0 ? <VolumeX /> : <Volume2 />}
          </button>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={isMuted ? 0 : volume}
            onChange={(e) => setVolume(parseFloat(e.target.value))}
            className={styles.volumeSlider}
          />
        </div>
      </div>

      <div className={styles.visualizer}>
        {[...Array(15)].map((_, i) => (
          <motion.div
            key={i}
            className={styles.bar}
            animate={{
              height: isPlaying && isLive && !isBuffering ? [10, 30, 15, 40, 10] : 4,
            }}
            transition={{
              duration: 1,
              repeat: Infinity,
              delay: i * 0.1,
              ease: "easeInOut",
            }}
          />
        ))}
      </div>
    </div>
  );
}
