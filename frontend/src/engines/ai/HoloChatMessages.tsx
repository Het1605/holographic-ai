import { useEffect, useRef } from 'react';
import { ChevronDown, Sparkles, Trash2, Volume2 } from 'lucide-react';
import type { AvatarExpressionName } from '@/engines/animation/ExpressionController';
import type { ChatHistoryEntry } from '@/types/events';

interface HoloChatMessagesProps {
  messages: ChatHistoryEntry[];
  streamingReply: string;
  activeEmotion: AvatarExpressionName;
  aiThinking: boolean;
  onReplayAudio: (text: string) => void;
  onClear: () => void;
  onClose: () => void;
}

/**
 * Scrollable holographic conversation log sitting cleanly above the message composer,
 * showing user messages, HOLO streaming replies with emotion badges, and audio replay.
 */
export function HoloChatMessages({
  messages,
  streamingReply,
  activeEmotion,
  aiThinking,
  onReplayAudio,
  onClear,
  onClose,
}: HoloChatMessagesProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, streamingReply, aiThinking]);

  return (
    <section className="fixed bottom-28 right-4 z-40 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-cyan-400/35 bg-[#051020]/92 shadow-[0_0_28px_rgba(0,240,255,0.16)] backdrop-blur-md">
      <div className="flex items-center justify-between border-b border-cyan-400/15 px-3.5 py-2 font-mono text-[11px] text-cyan-200">
        <div className="flex items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-cyan-400" />
          <span className="tracking-wider">CONVERSATION ({messages.length})</span>
        </div>

        <div className="flex items-center gap-2">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={onClear}
              title="Clear chat history"
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-cyan-300/75 transition hover:bg-cyan-400/15 hover:text-cyan-50"
            >
              <Trash2 className="h-3 w-3" />
              <span>Clear</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Collapse chat panel"
            className="rounded p-0.5 text-cyan-300/75 transition hover:bg-cyan-400/15 hover:text-cyan-50"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="max-h-[46vh] space-y-2 overflow-y-auto px-3.5 py-2.5 text-xs">
        {messages.length === 0 && !streamingReply && !aiThinking && (
          <p className="py-3 text-center font-mono text-[11px] text-cyan-300/55">
            No messages yet. Type a message below or use your microphone to talk with HOLO.
          </p>
        )}

        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          return (
            <div
              key={msg.id}
              className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[82%] rounded-xl border px-3 py-2 font-mono text-[11px] leading-relaxed ${
                  isUser
                    ? 'border-cyan-400/40 bg-cyan-400/15 text-cyan-50'
                    : 'border-cyan-400/20 bg-[#08172e]/90 text-cyan-100'
                }`}
              >
                <div className="mb-1 flex items-center justify-between gap-3 text-[9px] uppercase tracking-wider text-cyan-300/65">
                  <span>{isUser ? 'YOU' : `HOLO · ${msg.emotion ?? 'neutral'}`}</span>
                  {!isUser && (
                    <button
                      type="button"
                      onClick={() => onReplayAudio(msg.text)}
                      title="Speak this reply again"
                      className="rounded p-0.5 text-cyan-300/80 transition hover:bg-cyan-400/20 hover:text-cyan-50"
                    >
                      <Volume2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <p className="whitespace-pre-wrap break-words">{msg.text}</p>
              </div>
            </div>
          );
        })}

        {(aiThinking || streamingReply) && (
          <div className="flex justify-start">
            <div className="max-w-[82%] rounded-xl border border-cyan-400/35 bg-[#08172e]/95 px-3 py-2 font-mono text-[11px] leading-relaxed text-cyan-50">
              <div className="mb-1 flex items-center gap-2 text-[9px] uppercase tracking-wider text-cyan-300">
                <span>HOLO · {activeEmotion}</span>
                {aiThinking && <span className="animate-pulse text-amber-300">THINKING...</span>}
              </div>
              <p className="whitespace-pre-wrap break-words">
                {streamingReply || '...'}
              </p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
