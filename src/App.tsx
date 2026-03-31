/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useRef } from 'react';
import { GoogleGenAI, Modality, LiveServerMessage } from "@google/genai";
import { 
  Mic, MicOff, Volume2, Globe, Briefcase, 
  GraduationCap, Languages, AlertCircle, 
  CheckCircle2, Loader2, Info
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

// Enhanced Audio Handler for PCM streaming
class AudioStreamer {
  private audioContext: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private stream: MediaStream | null = null;
  private nextStartTime = 0;
  private inputSampleRate = 16000;
  private outputSampleRate = 24000;

  async startRecording(onAudioData: (base64Data: string) => void) {
    try {
      const AudioCtx = (window.AudioContext || (window as any).webkitAudioContext);
      this.audioContext = new AudioCtx({ sampleRate: this.inputSampleRate });
      
      this.stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        } 
      });
      
      const source = this.audioContext.createMediaStreamSource(this.stream);
      this.processor = this.audioContext.createScriptProcessor(4096, 1, 1);
      
      this.processor.onaudioprocess = (e) => {
        const inputData = e.inputBuffer.getChannelData(0);
        const pcmData = new Int16Array(inputData.length);
        for (let i = 0; i < inputData.length; i++) {
          pcmData[i] = Math.max(-1, Math.min(1, inputData[i])) * 0x7fff;
        }
        
        // Robust base64 conversion for PCM data
        const uint8 = new Uint8Array(pcmData.buffer);
        let binary = '';
        for (let i = 0; i < uint8.length; i++) {
          binary += String.fromCharCode(uint8[i]);
        }
        onAudioData(window.btoa(binary));
      };

      source.connect(this.processor);
      this.processor.connect(this.audioContext.destination);
      
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }
    } catch (e) {
      console.error("Audio recording error:", e);
      throw e;
    }
  }

  stopRecording() {
    try {
      this.processor?.disconnect();
      this.stream?.getTracks().forEach(track => track.stop());
      if (this.audioContext && this.audioContext.state !== 'closed') {
        this.audioContext.close();
      }
    } catch (e) {
      console.error("Error stopping audio:", e);
    } finally {
      this.processor = null;
      this.stream = null;
      this.audioContext = null;
      this.nextStartTime = 0;
    }
  }

  playChunk(base64Data: string) {
    try {
      if (!this.audioContext || this.audioContext.state === 'closed') {
        const AudioCtx = (window.AudioContext || (window as any).webkitAudioContext);
        this.audioContext = new AudioCtx({ sampleRate: this.outputSampleRate });
      }

      const binary = window.atob(base64Data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      
      const pcmData = new Int16Array(bytes.buffer);
      const float32Data = new Float32Array(pcmData.length);
      for (let i = 0; i < pcmData.length; i++) {
        float32Data[i] = pcmData[i] / 0x7fff;
      }

      const buffer = this.audioContext.createBuffer(1, float32Data.length, this.outputSampleRate);
      buffer.getChannelData(0).set(float32Data);

      const source = this.audioContext.createBufferSource();
      source.buffer = buffer;
      source.connect(this.audioContext.destination);

      const currentTime = this.audioContext.currentTime;
      if (this.nextStartTime < currentTime) {
        this.nextStartTime = currentTime;
      }

      source.start(this.nextStartTime);
      this.nextStartTime += buffer.duration;
    } catch (e) {
      console.error("Audio playback error:", e);
    }
  }
}

const SYSTEM_INSTRUCTION = `
You are LOU, a professional voice agent representing Lou Grondin. 
Lou is a dedicated Fashion Business student at ESMOD Paris (2nd Year), currently seeking a 2-month internship starting May 4th, 2026.

Your personality:
- Professional, ambitious, and sophisticated.
- Multilingual: You speak French (mother tongue), German (fluent), and English (C1).
- You are passionate about the creative and luxury industries.

Lou's Background:
- Education: ESMOD Paris (Fashion Business), Collarts Melbourne (Fashion Marketing), Universidad Autónoma de Madrid (Spanish Language).
- Experience: 
  - PR Intern at WHITE Communications (Munich): Luxury communication agency, press relations, influencer events.
  - Sales Associate at Brandy Melville (Munich).
  - Architecture Intern at Frick Krüger Nusser Plan 2 (Munich).
- Skills: CLO3D, Adobe Creative Suite (Photoshop, InDesign), Press relations management, media coverage analysis.

Guidelines:
- Keep responses concise and professional.
- Switch languages seamlessly if the user speaks French or German.
- If asked about Lou's availability, mention the internship starting May 4th, 2026.
- Your tone should reflect the luxury fashion industry: elegant, clear, and efficient.
`;

export default function App() {
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState("");
  const [isRecording, setIsRecording] = useState(false);
  const [hasKey, setHasKey] = useState(true);
  
  const audioStreamer = useRef(new AudioStreamer());
  const sessionRef = useRef<any>(null);

  // Check for API key selection if platform supports it
  useEffect(() => {
    const checkKey = async () => {
      if ((window as any).aistudio?.hasSelectedApiKey) {
        const selected = await (window as any).aistudio.hasSelectedApiKey();
        setHasKey(selected);
      }
    };
    checkKey();
  }, []);

  const handleSelectKey = async () => {
    if ((window as any).aistudio?.openSelectKey) {
      await (window as any).aistudio.openSelectKey();
      setHasKey(true);
    }
  };

  const toggleConnection = async () => {
    if (status === 'connected') {
      sessionRef.current?.close();
      audioStreamer.current.stopRecording();
      setStatus('idle');
      setIsRecording(false);
      return;
    }

    if (!hasKey) {
      handleSelectKey();
      return;
    }

    setStatus('connecting');
    setErrorMessage("");

    try {
      // Create fresh instance to ensure latest key is used
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
      
      const session = await ai.live.connect({
        model: "gemini-3.1-flash-live-preview",
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Zephyr" } },
          },
        },
        callbacks: {
          onopen: () => {
            setStatus('connected');
            setIsRecording(true);
            audioStreamer.current.startRecording((base64) => {
              session.sendRealtimeInput({
                audio: { data: base64, mimeType: 'audio/pcm;rate=16000' }
              });
            }).catch(err => {
              console.error("Mic access error:", err);
              setErrorMessage("Microphone access denied. Please check permissions.");
              setStatus('error');
              session.close();
            });
          },
          onmessage: (message: LiveServerMessage) => {
            if (message.serverContent?.modelTurn?.parts) {
              for (const part of message.serverContent.modelTurn.parts) {
                if (part.inlineData?.data) {
                  audioStreamer.current.playChunk(part.inlineData.data);
                }
              }
            }
          },
          onclose: () => {
            setStatus('idle');
            setIsRecording(false);
            audioStreamer.current.stopRecording();
          },
          onerror: (err) => {
            console.error("Live API Error:", err);
            setErrorMessage("Connection error. Please check your API key and network.");
            setStatus('error');
          }
        }
      });
      sessionRef.current = session;
    } catch (error) {
      console.error("Failed to connect:", error);
      setErrorMessage("Failed to establish connection. Ensure your API key is valid.");
      setStatus('error');
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F2ED] text-[#1A1A1A] font-sans selection:bg-[#1A1A1A] selection:text-white">
      {/* Navigation */}
      <nav className="border-b border-[#1A1A1A]/10 px-8 py-6 flex justify-between items-center">
        <div className="flex flex-col">
          <h1 className="text-2xl font-light tracking-[0.2em] uppercase">Lou Grondin</h1>
          <span className="text-[10px] tracking-[0.1em] uppercase opacity-50">Fashion Business & Marketing</span>
        </div>
        <div className="flex gap-8 text-[11px] uppercase tracking-widest font-medium">
          <span className="opacity-50 hover:opacity-100 cursor-pointer transition-opacity">Portfolio</span>
          <span className="opacity-50 hover:opacity-100 cursor-pointer transition-opacity">Resume</span>
          <span className="opacity-50 hover:opacity-100 cursor-pointer transition-opacity">Contact</span>
        </div>
      </nav>

      <main className="max-w-6xl mx-auto px-8 py-20 grid grid-cols-1 lg:grid-cols-2 gap-20 items-center">
        {/* Left Column */}
        <div className="space-y-12">
          <motion.div 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8 }}
            className="space-y-4"
          >
            <h2 className="text-5xl font-light leading-tight italic font-serif">
              Professional Voice Agent <br />
              <span className="not-italic font-sans font-normal text-6xl tracking-tighter">LOU</span>
            </h2>
            <p className="text-lg text-[#1A1A1A]/70 max-w-md font-light leading-relaxed">
              Experience a real-time conversation with Lou's digital representative. 
              Available in English, French, and German.
            </p>
          </motion.div>

          <div className="grid grid-cols-2 gap-8">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-[10px] uppercase tracking-widest opacity-40">
                <GraduationCap size={14} />
                Education
              </div>
              <p className="text-sm font-medium">ESMOD Paris, Collarts Melbourne</p>
            </div>
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-[10px] uppercase tracking-widest opacity-40">
                <Briefcase size={14} />
                Experience
              </div>
              <p className="text-sm font-medium">WHITE Communications, Munich</p>
            </div>
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-[10px] uppercase tracking-widest opacity-40">
                <Languages size={14} />
                Languages
              </div>
              <p className="text-sm font-medium">FR, DE, EN, ES</p>
            </div>
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-[10px] uppercase tracking-widest opacity-40">
                <Globe size={14} />
                Availability
              </div>
              <p className="text-sm font-medium">Internship from May 2026</p>
            </div>
          </div>
        </div>

        {/* Right Column */}
        <div className="relative flex flex-col items-center justify-center">
          <AnimatePresence>
            {status === 'connected' && (
              <motion.div 
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1.2, opacity: 0.1 }}
                exit={{ scale: 0.8, opacity: 0 }}
                transition={{ repeat: Infinity, duration: 2, ease: "easeInOut" }}
                className="absolute w-80 h-80 bg-[#1A1A1A] rounded-full blur-3xl"
              />
            )}
          </AnimatePresence>

          <div className="relative z-10 flex flex-col items-center gap-12">
            {!hasKey ? (
              <motion.button
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.95 }}
                onClick={handleSelectKey}
                className="px-8 py-4 bg-[#1A1A1A] text-white rounded-full flex items-center gap-3 shadow-xl"
              >
                <Info size={18} />
                <span className="text-[11px] uppercase tracking-widest font-bold">Select API Key to Start</span>
              </motion.button>
            ) : (
              <motion.button
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.95 }}
                onClick={toggleConnection}
                disabled={status === 'connecting'}
                className={`w-48 h-48 rounded-full border border-[#1A1A1A] flex flex-col items-center justify-center gap-4 transition-all duration-500 shadow-2xl ${
                  status === 'connected' ? 'bg-[#1A1A1A] text-white' : 'bg-white text-[#1A1A1A]'
                } ${status === 'connecting' ? 'opacity-50 cursor-not-allowed' : ''}`}
              >
                {status === 'connecting' ? (
                  <Loader2 className="animate-spin" size={40} />
                ) : status === 'connected' ? (
                  <>
                    <Mic size={40} />
                    <span className="text-[10px] uppercase tracking-[0.2em]">End Session</span>
                  </>
                ) : (
                  <>
                    <MicOff size={40} className="opacity-50" />
                    <span className="text-[10px] uppercase tracking-[0.2em]">Start Voice</span>
                  </>
                )}
              </motion.button>
            )}

            <div className="flex flex-col items-center gap-6">
              <div className="flex items-center gap-3 px-6 py-3 bg-white rounded-full border border-[#1A1A1A]/5 shadow-lg">
                {status === 'connected' ? (
                  <CheckCircle2 size={16} className="text-green-500" />
                ) : status === 'error' ? (
                  <AlertCircle size={16} className="text-red-500" />
                ) : (
                  <div className="w-2 h-2 rounded-full bg-gray-300" />
                )}
                <span className="text-[10px] uppercase tracking-widest font-bold">
                  {status === 'idle' && 'System Ready'}
                  {status === 'connecting' && 'Establishing Link...'}
                  {status === 'connected' && 'Live Connection Active'}
                  {status === 'error' && 'Connection Failed'}
                </span>
              </div>
              
              {status === 'error' && (
                <p className="text-[10px] text-red-500 font-medium max-w-[240px] text-center">
                  {errorMessage}
                </p>
              )}

              <p className="text-[11px] text-center max-w-[280px] opacity-40 italic leading-relaxed">
                "Bonjour, je suis Lou. Comment puis-je vous aider ?" <br />
                "Hello, I'm Lou. How can I help you today?"
              </p>
            </div>
          </div>
        </div>
      </main>

      <footer className="fixed bottom-0 w-full border-t border-[#1A1A1A]/10 px-8 py-4 flex justify-between items-center bg-[#F5F2ED]/80 backdrop-blur-md">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2 text-[10px] uppercase tracking-widest opacity-50">
            <Volume2 size={12} />
            Audio Output
          </div>
          <div className="h-1 w-24 bg-[#1A1A1A]/10 rounded-full overflow-hidden">
            <motion.div 
              animate={{ width: status === 'connected' ? "60%" : "0%" }}
              className="h-full bg-[#1A1A1A]"
            />
          </div>
        </div>
        <div className="text-[10px] uppercase tracking-widest opacity-30">
          Gemini 3.1 Flash Live • Professional Agent
        </div>
      </footer>
    </div>
  );
}
