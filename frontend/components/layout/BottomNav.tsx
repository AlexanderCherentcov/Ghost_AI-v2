'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { cn } from '@/lib/utils';
import { inboxUnreadTotal, useInboxStore } from '@/store/inbox.store';
import { useUIStore } from '@/store/ui.store';

function IconHistory({ active }: { active: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={active ? '2.2' : '1.6'} strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 3v5h5" />
      <path d="M3.05 13A9 9 0 1 0 6 5.3L3 8" />
      <path d="M12 7v5l3.5 2" />
    </svg>
  );
}

function IconChat({ active }: { active: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={active ? '2.2' : '1.6'} strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      <path d="M8 10h8M8 14h5" strokeWidth={active ? '1.8' : '1.3'} />
    </svg>
  );
}

function IconGallery({ active }: { active: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={active ? '2.2' : '1.6'} strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="M21 15l-5-5L5 21" />
    </svg>
  );
}

function IconPlans({ active }: { active: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={active ? '2.2' : '1.6'} strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="5" width="20" height="14" rx="3" />
      <path d="M2 10h20" />
      <path d="M6 15h3M14 15h4" />
    </svg>
  );
}

function IconInbox({ active }: { active: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={active ? '2.2' : '1.6'} strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 7h18s-3 0-3-7" />
      <path d="M13.7 21a2 2 0 0 1-3.4 0" />
    </svg>
  );
}

function IconProfile({ active }: { active: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={active ? '2.2' : '1.6'} strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 20c0-3.87 3.58-7 8-7s8 3.13 8 7" />
    </svg>
  );
}

const ITEMS = [
  { href: '/history', label: 'История', Icon: IconHistory, badge: false },
  { href: '/chat',    label: 'Чат',     Icon: IconChat,    badge: false },
  { href: '/gallery', label: 'Галерея', Icon: IconGallery, badge: false },
  { href: '/inbox',   label: 'Связь',   Icon: IconInbox,   badge: true },
  { href: '/billing', label: 'Тарифы',  Icon: IconPlans,   badge: false },
  { href: '/profile', label: 'Профиль', Icon: IconProfile, badge: false },
];

export function BottomNav() {
  const pathname = usePathname();
  const router = useRouter();
  const unread = useInboxStore(inboxUnreadTotal);

  return (
    <nav
      className="flex-shrink-0 border-t flex items-center lg:hidden"
      style={{
        height: 'calc(60px + env(safe-area-inset-bottom, 0px))',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        background: 'var(--panel-glass-sidebar)',
        borderColor: 'var(--panel-glass-border)',
        WebkitBackdropFilter: 'blur(14px)',
        backdropFilter: 'blur(14px)',
      }}
    >
      {ITEMS.map(({ href, label, Icon, badge }) => {
        const isActive = pathname === href || pathname.startsWith(`${href}/`);
        // На телефоне нет сайдбара с «Ознакомиться», поэтому вкладка «Чат» и есть
        // витрина всех моделей. Повторный тап по ней же (уже на /chat) должен
        // открыть витрину снова: router.push на тот же адрес страницу не обновляет.
        const handleClick = href === '/chat'
          ? () => {
              sessionStorage.setItem('newChat', '1');
              useUIStore.getState().requestDiscovery();
              router.push('/chat');
            }
          : undefined;
        const itemStyle = isActive ? {} : { color: 'var(--text-secondary)' };
        const itemClass = cn(
          'flex-1 min-w-0 flex flex-col items-center justify-center gap-1 py-2 transition-all relative touch-manipulation select-none',
          isActive ? 'text-accent' : '',
        );
        const count = badge ? unread : 0;
        const content = (
          <>
            {isActive && (
              <span className="absolute top-0 left-1/2 -translate-x-1/2 w-6 h-[2px] rounded-full bg-accent" />
            )}
            <span className={cn('relative flex items-center justify-center rounded-xl transition-all', isActive ? 'bg-[var(--accent-dim)] px-2.5 py-1' : 'px-1.5 py-1')}>
              <Icon active={isActive} />
              {count > 0 && (
                <span className="absolute -top-1 -right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-accent text-white text-[9px] leading-4 font-semibold text-center">
                  {count > 9 ? '9+' : count}
                </span>
              )}
            </span>
            <span className="text-[9px] min-[380px]:text-[10px] uppercase tracking-wide leading-none">{label}</span>
          </>
        );
        return handleClick ? (
          <button
            key={href}
            onClick={handleClick}
            className={itemClass}
            style={itemStyle}
            aria-label={count > 0 ? `${label}, ${count} новых` : label}
          >
            {content}
          </button>
        ) : (
          <Link
            key={href}
            href={href}
            className={itemClass}
            style={itemStyle}
            aria-label={count > 0 ? `${label}, ${count} новых` : label}
          >
            {content}
          </Link>
        );
      })}
    </nav>
  );
}
