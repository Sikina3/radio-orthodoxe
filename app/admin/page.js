"use client";
import { useState, useRef, useEffect, useEffectEvent } from "react";
import Navbar from "@/components/Navbar";
import { Mic, MicOff, Radio, Settings, LogOut, Music, PhoneCall, Check, X, PhoneOff } from "lucide-react";
import styles from "./admin.module.css";
import { io } from "socket.io-client";
import { AUDIO_SOCKET_OPTIONS, createRadioContext, createCapture, createPlayback, sendAudio, announceBroadcast } from "@/lib/radio-audio";
import { useRouter } from "next/navigation";

export default function AdminPage() {
  const socketRef = useRef(null);
  const [isLive, setIsLive] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [stream, setStream] = useState(null);
  const [audienceCount, setAudienceCount] = useState(0);
  const [showTitle, setShowTitle] = useState("La Divine Liturgie");
  const [schedule, setSchedule] = useState([]);
  const [newScheduleItem, setNewScheduleItem] = useState({ time: "", title: "", host: "" });
  const [showLibrary, setShowLibrary] = useState(false);
  const [libraryFiles, setLibraryFiles] = useState([
    { name: "Chant Byzantin 1.mp3", duration: "05:20" },
    { name: "Prière du Matin.mp3", duration: "12:45" },
    { name: "Cloches de la Cathédrale.wav", duration: "01:15" },
  ]);

  const [audioDevices, setAudioDevices] = useState([]);
  const [selectedDevice, setSelectedDevice] = useState("");

  // Prise de Parole
  const [pendingRequests, setPendingRequests] = useState([]);
  const [activeSpeaker, setActiveSpeaker] = useState(null);
  const activeSpeakerRef = useRef(null);
  const [listenerAudioEnabled, setListenerAudioEnabled] = useState(true);
  const listenerAudioEnabledRef = useRef(true);

  useEffect(() => {
    activeSpeakerRef.current = activeSpeaker;
    listenerAudioEnabledRef.current = listenerAudioEnabled;
    monitorRef.current?.volume(listenerAudioEnabled ? 1 : 0);
  }, [activeSpeaker, listenerAudioEnabled]);

  const captureStreamRef = useRef(null);
  const monitorRef = useRef(null);
  const broadcastingRef = useRef(false);
  const startingRef = useRef(false);
  const captureGenerationRef = useRef(0);
  const broadcastTitleRef = useRef("");
  const [audioError, setAudioError] = useState("");
  const router = useRouter();
  const onReconnect = useEffectEvent(async () => {
    if (!broadcastingRef.current) return;
    try {
      await announceBroadcast(socketRef.current, broadcastTitleRef.current);
      setAudioError("");
    } catch (err) {
      stopAll();
      setAudioError(err.message);
    }
  });

  useEffect(() => {
    const auth = localStorage.getItem("admin_auth");
    if (auth !== "true") {
      router.push("/admin/login");
      return;
    }

    const socket = io(AUDIO_SOCKET_OPTIONS);
    socket.on("connect", () => {
      onReconnect();
    });
    socket.on("disconnect", () => {
      monitorRef.current?.reset();
      if (broadcastingRef.current) setAudioError("Connexion interrompue. Reconnexion en cours…");
    });
    socketRef.current = socket;

    socket.on("user-count", (count) => {
      setAudienceCount(count);
    });

    socket.on("update-schedule", (newSchedule) => {
      setSchedule(newSchedule);
    });

    socket.on("pending-requests-update", (requests) => {
      setPendingRequests(requests);
    });

    socket.on("speaker-on-air", (speaker) => {
      activeSpeakerRef.current = speaker;
      monitorRef.current?.reset();
      setActiveSpeaker(speaker);
    });

    socket.on("speaker-off-air", () => {
      activeSpeakerRef.current = null;
      monitorRef.current?.reset();
      setActiveSpeaker(null);
    });

    socket.on("listener-audio-stream", data => {
      if (activeSpeakerRef.current) monitorRef.current?.push(data);
    });

    // Charger les périphériques audio
    const getDevices = async () => {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const audioInputs = devices.filter(device => device.kind === 'audioinput');
        setAudioDevices(audioInputs);
        if (audioInputs.length > 0) setSelectedDevice(audioInputs[0].deviceId);
      } catch (err) {
        console.error("Error listing devices:", err);
      }
    };
    getDevices();

    const captureGeneration = captureGenerationRef;
    return () => {
      captureGeneration.current++;
      broadcastingRef.current = false;
      processorRef.current?.stop();
      monitorRef.current?.stop();
      captureStreamRef.current?.getTracks().forEach(track => track.stop());
      const context = audioContextRef.current;
      if (context) { context.onstatechange = null; void context.close().catch(() => {}); }
      socket.disconnect();
    };
  }, [router]);

  useEffect(() => {
    if (stream) {
      stream.getAudioTracks().forEach(track => {
        track.enabled = !isMuted;
      });
    }
    
    // Effet de "Ducking" : baisse la musique quand on parle
    if (musicGainNodeRef.current && audioContextRef.current) {
      const targetGain = isMuted ? 1.0 : 0.3; // 30% du volume si le micro est ouvert
      const now = audioContextRef.current.currentTime;
      musicGainNodeRef.current.gain.setTargetAtTime(targetGain, now, 0.2); // Transition fluide de 200ms
    }
  }, [isMuted, stream]);

  const [playlist, setPlaylist] = useState([]);
  const playlistRef = useRef([]);
  const [currentTrackIndex, setCurrentTrackIndex] = useState(-1);
  const currentTrackIndexRef = useRef(-1);
  const [isPlaylistPlaying, setIsPlaylistPlaying] = useState(false);
  const isPlaylistPlayingRef = useRef(false);
  const musicSourceRef = useRef(null);
  const musicGainNodeRef = useRef(null);
  
  const audioContextRef = useRef(null);
  const processorRef = useRef(null);
  const sourceRef = useRef(null);
  const mixedOutputRef = useRef(null);

  // Synchroniser les refs avec les états pour éviter les stale closures
  useEffect(() => {
    isPlaylistPlayingRef.current = isPlaylistPlaying;
  }, [isPlaylistPlaying]);

  useEffect(() => {
    playlistRef.current = playlist;
  }, [playlist]);

  useEffect(() => {
    currentTrackIndexRef.current = currentTrackIndex;
  }, [currentTrackIndex]);

  const handleFileUpload = (e) => {
    const files = Array.from(e.target.files);
    const newTracks = files.map(file => ({
      name: file.name,
      file: file,
      url: URL.createObjectURL(file)
    }));
    setPlaylist(prev => [...prev, ...newTracks]);
  };

  const toggleLive = async (startMuted = false) => {
    if (!isLive) {
      if (startingRef.current) return;
      if (!socketRef.current?.connected) { setAudioError("Connexion au serveur indisponible."); return; }
      startingRef.current = true;
      const generation = ++captureGenerationRef.current;
      try {
        setAudioError("");
        const audioContext = createRadioContext();
        audioContextRef.current = audioContext;
        await audioContext.resume();
        if (startMuted) setIsMuted(true);
        const audioStream = await navigator.mediaDevices.getUserMedia({ 
          audio: {
            deviceId: selectedDevice ? { exact: selectedDevice } : undefined,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          } 
        });
        
        if (generation !== captureGenerationRef.current) { audioStream.getTracks().forEach(track => track.stop()); return; }
        captureStreamRef.current = audioStream;
        audioStream.getAudioTracks().forEach(track => { track.enabled = !(startMuted || isMuted); });
        setStream(audioStream);


        const mixedOutput = audioContext.createGain();
        mixedOutputRef.current = mixedOutput;

        const micSource = audioContext.createMediaStreamSource(audioStream);
        sourceRef.current = micSource;

        const highPass = audioContext.createBiquadFilter();
        highPass.type = "highpass";
        highPass.frequency.value = 100;

        const eqPresence = audioContext.createBiquadFilter();
        eqPresence.type = "peaking";
        eqPresence.frequency.value = 3000;
        eqPresence.gain.value = 3;

        const compressor = audioContext.createDynamicsCompressor();
        compressor.threshold.setValueAtTime(-24, audioContext.currentTime);
        
        micSource.connect(highPass);
        highPass.connect(eqPresence);
        eqPresence.connect(compressor);
        compressor.connect(mixedOutput);

        const musicGain = audioContext.createGain();
        musicGainNodeRef.current = musicGain;
        musicGain.connect(mixedOutput);

        const capture = await createCapture(audioContext, mixedOutput, pcm => {
          if (broadcastingRef.current) sendAudio(socketRef.current, "audio-data", pcm);
        });
        if (generation !== captureGenerationRef.current) { capture.stop(); return; }
        processorRef.current = capture;
        const monitor = await createPlayback(audioContext);
        if (generation !== captureGenerationRef.current) {
          capture.stop(); monitor.stop(); return;
        }
        monitorRef.current = monitor;
        monitor.volume(listenerAudioEnabledRef.current ? 1 : 0);
        await announceBroadcast(socketRef.current, showTitle);
        if (generation !== captureGenerationRef.current) return;
        broadcastTitleRef.current = showTitle;
        broadcastingRef.current = true;
        setIsLive(true);
        audioContext.onstatechange = () => {
          if (broadcastingRef.current && audioContext.state !== "running") {
            setAudioError("Le navigateur a suspendu le micro. Touchez Reprendre le son.");
          }
        };
      } catch (err) {
        if (generation !== captureGenerationRef.current) return;
        console.error("Error accessing microphone:", err);
        stopAll();
        setAudioError(err.message || "Impossible de démarrer le microphone.");
      } finally {
        startingRef.current = false;
      }
    } else {
      stopAll();
    }
  };

  const stopAll = () => {
    captureGenerationRef.current++;
    broadcastingRef.current = false;
    setIsPlaylistPlaying(false);
    isPlaylistPlayingRef.current = false;
    processorRef.current?.stop(); processorRef.current = null;
    monitorRef.current?.stop(); monitorRef.current = null;
    if (sourceRef.current) { sourceRef.current.disconnect(); sourceRef.current = null; }
    if (musicSourceRef.current) {
      musicSourceRef.current.onended = null;
      try { musicSourceRef.current.stop(); } catch { /* already ended */ }
      musicSourceRef.current = null;
    }
    const context = audioContextRef.current;
    audioContextRef.current = null;
    if (context) { context.onstatechange = null; void context.close().catch(() => {}); }
    captureStreamRef.current?.getTracks().forEach(track => track.stop());
    captureStreamRef.current = null;
    setStream(null);
    setIsLive(false);
    if (socketRef.current?.connected) socketRef.current.emit("stop-stream");
  };

  const playNextTrack = async (indexOverride = -1) => {
    const currentPlaylist = playlistRef.current;
    if (currentPlaylist.length === 0) return;
    if (!audioContextRef.current) return;
    
    let nextIndex;
    if (indexOverride !== -1) {
      nextIndex = indexOverride;
    } else {
      nextIndex = (currentTrackIndexRef.current + 1) % currentPlaylist.length;
    }
    
    setCurrentTrackIndex(nextIndex);
    currentTrackIndexRef.current = nextIndex;
    
    try {
      const track = currentPlaylist[nextIndex];
      const response = await fetch(track.url);
      const arrayBuffer = await response.arrayBuffer();
      const audioBuffer = await audioContextRef.current.decodeAudioData(arrayBuffer);

      if (musicSourceRef.current) {
        musicSourceRef.current.onended = null;
        try { musicSourceRef.current.stop(); } catch(e) {}
      }

      const source = audioContextRef.current.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(musicGainNodeRef.current);
      
      source.onended = () => {
        if (isPlaylistPlayingRef.current) {
          playNextTrack();
        }
      };

      source.start(0);
      musicSourceRef.current = source;
      setIsPlaylistPlaying(true);
    } catch (e) {
      console.error("Error playing track:", e);
      // En cas d'erreur, on tente de passer au suivant après un court délai
      if (isPlaylistPlayingRef.current) {
        setTimeout(() => playNextTrack(), 1000);
      }
    }
  };

  const updateSchedule = () => {
    if (newScheduleItem.time && newScheduleItem.title) {
      const updated = [...schedule, newScheduleItem].sort((a, b) => a.time.localeCompare(b.time));
      setSchedule(updated);
      if (socketRef.current) socketRef.current.emit("update-schedule", updated);
      setNewScheduleItem({ time: "", title: "", host: "" });
    }
  };

  const removeScheduleItem = (index) => {
    const updated = schedule.filter((_, i) => i !== index);
    setSchedule(updated);
    if (socketRef.current) socketRef.current.emit("update-schedule", updated);
  };

  const handleLogout = () => {
    localStorage.removeItem("admin_auth");
    router.push("/admin/login");
  };

  const acceptSpeakRequest = (socketId) => {
    if (socketRef.current) socketRef.current.emit("accept-speak-request", { socketId });
  };

  const rejectSpeakRequest = (socketId) => {
    if (socketRef.current) socketRef.current.emit("reject-speak-request", { socketId });
  };

  const endSpeakSession = () => {
    if (socketRef.current) socketRef.current.emit("end-speak-session");
  };

  return (
    <div className={styles.container}>
      <Navbar />
      
      <main className={styles.main}>
        <div className={styles.header}>
          <div className={styles.headerTop}>
            <h1>Tableau de Bord Admin</h1>
            <button onClick={handleLogout} className={styles.logoutBtn}>
              <LogOut size={18} /> Déconnexion
            </button>
          </div>
          <p>Gérez vos émissions et lancez votre direct.</p>
          {audioError && <div role="alert"><p>{audioError}</p>{isLive && <button onClick={async () => {
            try { await audioContextRef.current?.resume(); setAudioError(""); }
            catch { setAudioError("Impossible de reprendre le son. Relancez le direct."); }
          }}>Reprendre le son</button>}</div>}
        </div>

        <div className={styles.grid}>
          <div className={`${styles.card} ${isLive ? styles.liveCard : ""} glass`}>
            <div className={styles.cardHeader}>
              <div className={styles.iconWrapper}>
                <Radio className={isLive ? styles.pulseIcon : ""} />
              </div>
              <div>
                <h3>Diffusion en Direct</h3>
                <p>{isLive ? "Vous êtes en direct" : "Hors ligne"}</p>
              </div>
            </div>

            <div className={styles.liveSettings}>
              <label>Nom de l&apos;émission :</label>
              <input 
                type="text" 
                value={showTitle} 
                onChange={(e) => setShowTitle(e.target.value)}
                placeholder="Ex: La Divine Liturgie"
                disabled={isLive}
                className={styles.adminInput}
              />
            </div>

            <div className={styles.controls}>
              <button 
                className={`${styles.liveBtn} ${isLive ? styles.stopBtn : styles.startBtn}`}
                onClick={() => toggleLive()}
              >
                {isLive ? "Arrêter la Diffusion" : "Lancer le Direct"}
              </button>
              
              {isLive && (
                <button 
                  className={styles.muteBtn}
                  onClick={() => setIsMuted(!isMuted)}
                >
                  {isMuted ? <MicOff /> : <Mic />}
                </button>
              )}
            </div>
          </div>

          <div className={`${styles.card} glass`}>
            <div className={styles.cardHeader}>
              <div className={styles.iconWrapper}>
                <Music />
              </div>
              <div>
                <h3>Régie Musicale (Auto-DJ)</h3>
                <p>{playlist.length} morceaux en attente</p>
              </div>
            </div>
            
            <div className={styles.playlistControls}>
              <input 
                type="file" 
                multiple 
                accept="audio/*" 
                onChange={handleFileUpload}
                id="music-upload"
                hidden
              />
              <label htmlFor="music-upload" className={styles.secondaryBtn}>
                + Ajouter des MP3
              </label>
              
              {playlist.length > 0 && (
                <button 
                  className={`${styles.playBtn} ${isPlaylistPlaying ? styles.stopBtn : styles.startBtn}`}
                  onClick={async () => {
                    if (!isLive) {
                      await toggleLive(true); // Démarrer en Mute par défaut
                      setTimeout(() => playNextTrack(), 500);
                    } else {
                      if (isPlaylistPlaying) {
                        setIsPlaylistPlaying(false);
                        if (musicSourceRef.current) {
                          musicSourceRef.current.onended = null;
                          musicSourceRef.current.stop();
                        }
                      } else {
                        playNextTrack();
                      }
                    }
                  }}
                >
                  {isPlaylistPlaying ? "Arrêter la Musique" : (!isLive ? "Démarrer Direct + Musique" : "Lancer la Playlist")}
                </button>
              )}
            </div>
            
            <div className={styles.playlistScroll}>
              {playlist.map((track, i) => (
                <div key={i} className={`${styles.playlistItem} ${currentTrackIndex === i ? styles.activeTrack : ""}`}>
                  <span className={styles.trackNumber}>{i + 1}</span>
                  <span className={styles.trackName}>{track.name}</span>
                  {currentTrackIndex === i && isPlaylistPlaying && <div className={styles.playingDot} />}
                </div>
              ))}
              {playlist.length === 0 && <p className={styles.emptyHint}>Glissez vos fichiers ici pour créer une playlist</p>}
            </div>
          </div>

          <div className={`${styles.card} glass`}>
            <div className={styles.cardHeader}>
              <div className={styles.iconWrapper}>
                <Settings />
              </div>
              <div>
                <h3>Paramètres Audio</h3>
                <p>Configuration de la source</p>
              </div>
            </div>
            <div className={styles.audioSettings}>
              <select 
                className={styles.adminSelect} 
                value={selectedDevice}
                onChange={(e) => setSelectedDevice(e.target.value)}
                disabled={isLive}
              >
                {audioDevices.map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || `Microphone ${device.deviceId.slice(0, 5)}`}
                  </option>
                ))}
                {audioDevices.length === 0 && <option>Aucun micro détecté</option>}
              </select>
              <p className={styles.hint}>Qualité : 12kHz Mono PCM (~192kbps)</p>
            </div>
          </div>
        </div>

        <div className={styles.managementGrid}>
          <div className={`${styles.card} glass`}>
            <h2>Programmation (À Venir)</h2>
            <div className={styles.scheduleForm}>
              <input 
                type="time" 
                value={newScheduleItem.time} 
                onChange={(e) => setNewScheduleItem({...newScheduleItem, time: e.target.value})}
              />
              <input 
                type="text" 
                placeholder="Titre de l'émission" 
                value={newScheduleItem.title}
                onChange={(e) => setNewScheduleItem({...newScheduleItem, title: e.target.value})}
              />
              <input 
                type="text" 
                placeholder="Animateur" 
                value={newScheduleItem.host}
                onChange={(e) => setNewScheduleItem({...newScheduleItem, host: e.target.value})}
              />
              <button onClick={updateSchedule} className={styles.addBtn}>Ajouter</button>
            </div>
            <div className={styles.adminScheduleList}>
              {schedule.map((item, i) => (
                <div key={i} className={styles.adminScheduleItem}>
                  <span className={styles.time}>{item.time}</span>
                  <div className={styles.info}>
                    <strong>{item.title}</strong>
                    <span>{item.host}</span>
                  </div>
                  <button onClick={() => removeScheduleItem(i)} className={styles.removeBtn}>×</button>
                </div>
              ))}
            </div>
          </div>

          <div className={styles.statsSection}>
            <div className={`${styles.card} glass`}>
              <h2>Auditeurs en Attente</h2>
              {activeSpeaker ? (
                <div className={styles.activeSpeakerBox}>
                  <div className={styles.activeSpeakerHeader}>
                    <div className={styles.activeSpeakerDot} />
                    <span>En Antenne</span>
                  </div>
                  <h3 className={styles.activeSpeakerName}>{activeSpeaker.name}</h3>
                  <button onClick={endSpeakSession} className={styles.hangUpBtnAdmin}>
                    <PhoneOff size={16} /> Raccrocher
                  </button>
                </div>
              ) : pendingRequests.length > 0 ? (
                <div className={styles.pendingList}>
                  {pendingRequests.map((req, i) => (
                    <div key={req.socketId} className={styles.pendingItem}>
                      <span className={styles.pendingNumber}>{i+1}</span>
                      <span className={styles.pendingName}>{req.name}</span>
                      <div className={styles.pendingActions}>
                        <button onClick={() => acceptSpeakRequest(req.socketId)} className={styles.acceptBtn} title="Accepter"><Check size={16}/></button>
                        <button onClick={() => rejectSpeakRequest(req.socketId)} className={styles.rejectBtn} title="Refuser"><X size={16}/></button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className={styles.emptyRequests}>
                  <PhoneCall size={24} opacity={0.3} />
                  <p>Aucune demande pour le moment</p>
                </div>
              )}
            </div>

            <h2 style={{marginTop: "2rem"}}>Statistiques d&apos;Audience</h2>
            <div className={styles.statsGrid}>
              <div className={styles.statCard}>
                <span className={styles.statValue}>{audienceCount}</span>
                <span className={styles.statLabel}>Auditeurs Actuels</span>
              </div>
              <div className={styles.statCard}>
                <span className={styles.statValue}>1.2k</span>
                <span className={styles.statLabel}>Total Aujourd&apos;hui</span>
              </div>
              <div className={styles.statCard}>
                <span className={styles.statValue}>4.8/5</span>
                <span className={styles.statLabel}>Note Moyenne</span>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
