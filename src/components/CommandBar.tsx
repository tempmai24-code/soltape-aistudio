import { FormEvent, useState } from 'react';
import { ArrowUp, Loader2, X } from 'lucide-react';
import { CommandMessage } from '../types';

interface CommandBarProps {
  messages: CommandMessage[];
  loading: boolean;
  onSend: (text: string) => void;
  onClear: () => void;
  compact?: boolean;
}

export function CommandBar({
  messages,
  loading,
  onSend,
  onClear,
  compact = false,
}: CommandBarProps) {
  const [input, setInput] = useState('');
  const [expanded, setExpanded] = useState(false);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || loading) return;
    onSend(trimmed);
    setInput('');
    setExpanded(true);
  };

  const latest = messages[messages.length - 1];

  return (
    <div className="w-full">
      {expanded && messages.length > 0 && (
        <div className="mb-2 rounded-xl border border-[#1d262b] bg-[#101518] p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-medium text-[#8b9aa4]">SolTape Console</span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onClear}
                className="text-xs text-[#8b9aa4] hover:text-[#f3f6f8] cursor-pointer"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                className="text-[#8b9aa4] hover:text-[#f3f6f8] cursor-pointer"
                aria-label="Hide console replies"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <div className="max-h-44 space-y-2 overflow-y-auto pr-1 text-xs">
            {messages.slice(-6).map((msg) => (
              <div
                key={msg.id}
                className={`rounded-lg px-2.5 py-2 ${
                  msg.role === 'user'
                    ? 'bg-[#151c21] text-[#f3f6f8]'
                    : msg.role === 'error'
                      ? 'border border-[#f43f5e]/30 bg-[#f43f5e]/10 text-[#fda4af]'
                      : 'border border-[#1d262b] bg-[#0b1013] text-[#d5dee4]'
                }`}
              >
                <p className="leading-relaxed">{msg.text}</p>
                {msg.changes && msg.changes.length > 0 && (
                  <p className="mt-1 font-mono text-[11px] text-[#22c55e]">
                    Applied: {msg.changes.join(' · ')}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {!expanded && latest && latest.role !== 'user' && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="mb-2 flex w-full items-center justify-between gap-2 rounded-lg border border-[#1d262b] bg-[#101518] px-3 py-1.5 text-left text-xs text-[#8b9aa4] hover:text-[#f3f6f8] cursor-pointer"
        >
          <span className="truncate">{latest.text}</span>
          <span className="shrink-0 font-mono text-[11px] text-[#22c55e]">View</span>
        </button>
      )}

      <form
        onSubmit={handleSubmit}
        className={`flex items-center gap-2 rounded-2xl border border-[#1d262b] bg-[#101518] pl-4 pr-1.5 transition-colors focus-within:border-[#2c3a42] ${
          compact ? 'h-11' : 'h-12'
        }`}
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Message SolTape... (e.g. tighten stop loss to 8%)"
          className="min-w-0 flex-1 bg-transparent text-sm text-[#f3f6f8] placeholder:text-[#657580] focus:outline-none"
          aria-label="Message SolTape command console"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#22c55e] text-[#070a0c] transition-opacity hover:opacity-90 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
          aria-label="Send command"
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <ArrowUp className="h-4 w-4" />
          )}
        </button>
      </form>
    </div>
  );
}
