'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useInboxStore } from '@/store/inbox.store';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/utils';

type Tab = 'support' | 'news';
type SupportMessage = { id: string; direction: 'IN' | 'OUT'; text: string; createdAt: string };
type Notice = { id: string; kind: string; title: string; body: string; createdAt: string };

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString('ru', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function InboxPage() {
  const [tab, setTab] = useState<Tab>('support');
  const [support, setSupport] = useState<SupportMessage[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [counts, setCounts] = useState({ support: 0, news: 0 });
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const pickedTab = useRef(false);
  const tabRef = useRef<Tab>('support');
  const requestId = useRef(0);

  useEffect(() => { tabRef.current = tab; stick.current = true; }, [tab]);

  async function load(active: Tab) {
    const id = ++requestId.current;
    const data = await api.inbox.load();
    if (id !== requestId.current) return;
    setSupport(data.support);
    setNotices(data.notices);
    setCounts({ support: data.supportUnread, news: data.newsUnread });
    setLoaded(true);
    if (!pickedTab.current) {
      pickedTab.current = true;
      if (data.supportUnread === 0 && data.newsUnread > 0 && active === 'support') {
        setTab('news');
        return;
      }
    }
    await api.inbox.read(active).catch(() => {});
    await useInboxStore.getState().refresh();
  }

  useEffect(() => {
    let stop = false;
    let announced = false;
    const run = () => {
      load(tabRef.current).catch(() => {
        if (stop || announced) return;
        announced = true;
        useToast.getState().show('Не удалось открыть сообщения', 'error');
      });
    };
    run();
    const timer = setInterval(run, 8000);
    return () => { stop = true; clearInterval(timer); };
  }, [tab]);

  useEffect(() => {
    if (!stick.current) return;
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [support, notices, tab, loaded]);

  function onScroll() {
    const el = scroller.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }

  async function send() {
    const message = text.trim();
    if (!message || sending) return;
    setSending(true);
    stick.current = true;
    try {
      await api.support.send({ message });
      setText('');
      await load('support');
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : 'Не удалось отправить';
      useToast.getState().show(detail, 'error');
    } finally {
      setSending(false);
    }
  }

  const supportBadge = tab === 'support' ? 0 : counts.support;
  const newsBadge = tab === 'news' ? 0 : counts.news;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <header className="px-3 sm:px-6 pt-3 sm:pt-5 pb-3 border-b border-[var(--border)]">
        <div className="max-w-2xl mx-auto w-full">
          <h1 className="text-lg sm:text-xl font-medium mb-3" style={{ color: 'var(--text-primary)' }}>Сообщения</h1>
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl" style={{ background: 'var(--bg-elevated)' }} role="tablist">
            <TabButton active={tab === 'support'} label="Поддержка" count={supportBadge} onClick={() => setTab('support')} />
            <TabButton active={tab === 'news'} label="Новости" count={newsBadge} onClick={() => setTab('news')} />
          </div>
        </div>
      </header>

      <div ref={scroller} onScroll={onScroll} className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6" style={{ touchAction: 'pan-y' }}>
        <div className={cn('max-w-2xl mx-auto w-full min-h-full py-4 flex flex-col', tab === 'support' ? 'justify-end' : 'justify-start')}>
          <div className="space-y-3">
          {tab === 'support' && (
            support.length === 0
              ? <Empty text="Напишите вопрос — ответ поддержки появится здесь." />
              : support.map((item) => <SupportBubble key={item.id} item={item} />)
          )}
          {tab === 'news' && (
            notices.length === 0
              ? <Empty text="Здесь будут новости и сообщения о технических работах." />
              : notices.map((item) => <NewsCard key={item.id} item={item} />)
          )}
          <div ref={bottom} />
          </div>
        </div>
      </div>

      {tab === 'support' && (
        <form
          className="border-t border-[var(--border)] px-3 sm:px-6 py-3"
          onSubmit={(e) => { e.preventDefault(); void send(); }}
        >
          <div className="max-w-2xl mx-auto w-full flex items-end gap-2">
            <label className="sr-only" htmlFor="inbox-text">Сообщение в поддержку</label>
            <textarea
              id="inbox-text"
              value={text}
              rows={1}
              placeholder="Напишите в поддержку"
              onChange={(e) => {
                setText(e.target.value);
                e.target.style.height = 'auto';
                e.target.style.height = `${Math.min(e.target.scrollHeight, 128)}px`;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              className="flex-1 min-h-11 max-h-32 resize-none rounded-xl border border-[var(--border)] bg-[var(--bg-input)] px-3 py-2.5 text-base focus:outline-none focus:border-accent"
              style={{ color: 'var(--text-primary)', fontSize: 16 }}
            />
            <button
              type="submit"
              disabled={sending || !text.trim()}
              aria-label="Отправить"
              className="btn btn-primary h-11 w-11 min-[400px]:w-auto min-[400px]:px-5 px-0 text-sm shrink-0 disabled:opacity-40"
            >
              {sending ? '...' : (
                <>
                  <span className="min-[400px]:hidden" aria-hidden="true">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 2L11 13" /><path d="M22 2l-7 20-4-9-9-4 20-7z" /></svg>
                  </span>
                  <span className="hidden min-[400px]:inline">Отправить</span>
                </>
              )}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function TabButton({ active, label, count, onClick }: { active: boolean; label: string; count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        'min-h-11 rounded-lg text-sm font-medium flex items-center justify-center gap-2 transition-colors',
        active ? 'bg-accent text-white' : '',
      )}
      style={active ? undefined : { color: 'var(--text-secondary)' }}
    >
      {label}
      {count > 0 && (
        <span className={cn('min-w-[18px] h-[18px] px-1 rounded-full text-[10px] leading-[18px] font-semibold', active ? 'bg-white text-accent' : 'bg-accent text-white')}>
          {count > 9 ? '9+' : count}
        </span>
      )}
    </button>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <p className="text-sm text-center py-10 px-4" style={{ color: 'var(--text-secondary)' }}>{text}</p>
  );
}

function SupportBubble({ item }: { item: SupportMessage }) {
  const mine = item.direction === 'IN';
  return (
    <div className={cn('flex', mine ? 'justify-end' : 'justify-start')}>
      <div
        className={cn('max-w-[88%] sm:max-w-[75%] rounded-2xl px-3.5 py-2.5 text-sm whitespace-pre-wrap break-words', mine ? 'bg-accent rounded-br-md' : 'rounded-bl-md')}
        style={mine
          ? { color: '#fff' }
          : { background: 'var(--panel-glass)', border: '1px solid var(--panel-glass-border)', color: 'var(--text-primary)' }}
      >
        <p className="text-[10px] uppercase tracking-wide mb-1" style={{ color: mine ? 'rgba(255,255,255,.72)' : 'var(--text-muted)' }}>
          {mine ? 'Вы' : 'Поддержка'}
        </p>
        {item.text}
        <p className="text-[10px] mt-1" style={{ color: mine ? 'rgba(255,255,255,.62)' : 'var(--text-muted)' }}>
          {formatWhen(item.createdAt)}
        </p>
      </div>
    </div>
  );
}

function NewsCard({ item }: { item: Notice }) {
  const maintenance = item.kind === 'maintenance';
  return (
    <article
      className="rounded-2xl px-4 py-3"
      style={{
        background: maintenance ? 'rgba(251,191,36,.10)' : 'var(--panel-glass)',
        border: `1px solid ${maintenance ? 'rgba(251,191,36,.35)' : 'var(--panel-glass-border)'}`,
      }}
    >
      <p className="text-[10px] uppercase tracking-wider mb-1" style={{ color: 'var(--text-secondary)' }}>
        {maintenance ? 'Техработы' : 'Новость'}
      </p>
      <h2 className="text-sm font-semibold mb-1" style={{ color: 'var(--text-primary)' }}>{item.title}</h2>
      <p className="text-sm whitespace-pre-wrap break-words" style={{ color: 'var(--text-secondary)' }}>{item.body}</p>
      <p className="text-[10px] mt-2" style={{ color: 'var(--text-muted)' }}>{formatWhen(item.createdAt)}</p>
    </article>
  );
}
