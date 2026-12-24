import { useRouter } from '@tanstack/react-router';
import type { ComponentProps } from 'react';

type NavAnchorProps = Omit<ComponentProps<'a'>, 'href' | 'onClick'> & { href: string };

/** An in-app link to a path the server sent: navigates without a reload, keeps ⌘-click and friends. */
export function NavAnchor({ href, children, ...props }: NavAnchorProps) {
  const router = useRouter();
  return (
    <a
      href={href}
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void router.navigate({ href });
      }}
      {...props}
    >
      {children}
    </a>
  );
}
