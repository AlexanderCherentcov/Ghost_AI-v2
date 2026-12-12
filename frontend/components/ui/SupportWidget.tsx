'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { motion, AnimatePresence } from 'framer-motion';
import { api } from '@/lib/api';
import { useAuthStore } from '@/store/auth.store';
import { inboxUnreadTotal, useInboxStore } from '@/store/inbox.store';

type ThreadMessage = { id: string; direction: 'IN' | 'OUT'; text: string; createdAt: string };

export function SupportWidget() {
  const { user } = useAuthStore();
  const unread = useInboxStore(inboxUnreadTotal);
  const [open, setOpen]       = useState(false);
  const [message, setMessage] = useState('');
  const [email, setEmail]     = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent]       = useState(false);
  const [error, setError]     = useState('');
  const [thread, setThread]   = useState<ThreadMessage[]>([]);

  async function handleSend() {
    if (!message.trim()) return;
    if (!user && !email.trim()) { setError('Укажите email для ответа'); return; }
    setSending(true);
    setError('');
    try {
      await api.support.send({
        message: message.trim(),
        email: user ? undefined : email.trim(),
      });
      setSent(!user);
      setMessage('');
      if (user) {
        setThread((prev) => [...prev, {
          id: `local-${Date.now()}`,
          direction: 'IN',
          text: message.trim(),
          createdAt: new Date().toISOString(),
        }]);
      }
    } catch {
      setError('Не удалось отправить. Попробуйте позже.');
    } finally {
      setSending(false);
    }
  }

  useEffect(() => {
    if (!user) return;
    void useInboxStore.getState().refresh();
    const timer = setInterval(() => void useInboxStore.getState().refresh(), 20_000);
    return () => clearInterval(timer);
  }, [user]);

  useEffect(() => {
    if (!open || !user) return;
    let stop = false;
    async function load() {
      try {
        const data = await api.support.thread();
        if (!stop) setThread(data.messages);
      } catch { /* окно поддержки не должно ронять страницу */ }
    }
    load();
    const timer = setInterval(load, 8000);
    return () => { stop = true; clearInterval(timer); };
  }, [open, user]);

  function handleClose() {
    setOpen(false);
    setSent(false);
    setError('');
  }

  return (
    <>
      {user ? (
        <Link
          href="/inbox"
          className="fixed right-4 sm:right-6 z-40 w-12 h-12 rounded-full bg-accent shadow-lg shadow-accent/30 flex items-center justify-center hover:scale-110 transition-transform"
          style={{ bottom: 'max(1.5rem, calc(env(safe-area-inset-bottom) + 0.75rem))' }}
          aria-label={unread > 0 ? `Сообщения, ${unread} новых` : 'Сообщения'}
        >
          <img src="/ghostline-logo-icon-sm.png" alt="" className="w-7 h-7 rounded-[7px] object-cover" />
          {unread > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-white text-accent text-[10px] leading-[18px] font-semibold text-center">
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </Link>
      ) : (
      <button
        onClick={() => setOpen(true)}
        className="fixed right-4 sm:right-6 z-40 w-12 h-12 rounded-full bg-accent shadow-lg shadow-accent/30 flex items-center justify-center hover:scale-110 transition-transform"
        style={{ bottom: 'max(1.5rem, calc(env(safe-area-inset-bottom) + 0.75rem))' }}
        aria-label="Поддержка"
      >
        <img src="/ghostline-logo-icon-sm.png" alt="" className="w-7 h-7 rounded-[7px] object-cover" />
      </button>
      )}

      {/* Backdrop */}
      <AnimatePresence>
        {!user && open && (
          <motion.div
            key="backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-40 bg-black/50"
            onClick={handleClose}
          />
        )}
      </AnimatePresence>

      {/* Panel */}
      <AnimatePresence>
        {!user && open && (
          <motion.div
            key="panel"
            initial={{ opacity: 0, y: 20, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.96 }}
            transition={{ duration: 0.2 }}
            className="fixed bottom-24 right-6 z-50 w-[min(320px,calc(100vw-32px))] rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] shadow-2xl p-5"
          >
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <img src="/ghostline-logo-icon-sm.png" alt="" className="w-[18px] h-[18px] rounded-[5px] object-cover" />
                <span className="font-medium text-white text-sm">Поддержка</span>
              </div>
              <button
                onClick={handleClose}
                className="text-[rgba(255,255,255,0.55)] hover:text-white transition-colors text-lg leading-none"
              >
                ×
              </button>
            </div>

            {sent ? (
              <div className="text-center py-4">
                <p className="text-accent text-2xl mb-2">✓</p>
                <p className="text-white text-sm font-medium mb-1">Сообщение отправлено!</p>
                <p className="text-[rgba(255,255,255,0.6)] text-xs">Если напишете из аккаунта, ответ придёт в раздел «Сообщения».</p>
                <button
                  onClick={handleClose}
                  className="mt-4 text-sm text-accent hover:opacity-80"
                >
                  Закрыть
                </button>
              </div>
            ) : (
              <>
                {!user && (
                  <input
                    type="email"
                    placeholder="Ваш email для ответа"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full mb-3 px-3 py-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg-base)] text-sm text-white placeholder-[rgba(255,255,255,0.3)] focus:outline-none focus:border-accent"
                    style={{ fontSize: '16px' }}
                  />
                )}
                {user && (
                  <p className="text-xs text-[rgba(255,255,255,0.55)] mb-3">
                    Ответ оператора появится в этом окне.
                  </p>
                )}
                {user && thread.length > 0 && (
                  <div className="mb-3 max-h-48 overflow-y-auto space-y-2">
                    {thread.map((item) => (
                      <div
                        key={item.id}
                        className={`rounded-xl px-3 py-2 text-xs leading-relaxed ${
                          item.direction === 'OUT'
                            ? 'bg-accent/15 text-white'
                            : 'bg-white/5 text-[rgba(255,255,255,0.75)]'
                        }`}
                      >
                        <p className="mb-1 text-[10px] uppercase tracking-wide text-[rgba(255,255,255,0.4)]">
                          {item.direction === 'OUT' ? 'Поддержка' : 'Вы'}
                        </p>
                        {item.text}
                      </div>
                    ))}
                  </div>
                )}
                <textarea
                  placeholder="Опишите вашу проблему или вопрос..."
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  rows={4}
                  className="w-full px-3 py-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg-base)] text-sm text-white placeholder-[rgba(255,255,255,0.3)] focus:outline-none focus:border-accent resize-none"
                  style={{ fontSize: '16px' }}
                />
                {error && (
                  <p className="mt-2 text-xs text-red-400">{error}</p>
                )}
                <button
                  onClick={handleSend}
                  disabled={sending || !message.trim()}
                  className="mt-3 w-full btn btn-primary h-10 text-sm disabled:opacity-40"
                >
                  {sending ? 'Отправка...' : 'Отправить'}
                </button>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
