import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from './api';
import { SessionBoundary } from './session';
import { AutomaticIconsProvider } from './AutomaticIcon';
import { readBookmarklet } from './bookmarklet';
import { QuickAdd } from './QuickAdd';
import { App } from './App';
import { ContextMenuProvider } from './ContextMenu';
import './styles.css';

const queryClient = new QueryClient({ defaultOptions: { queries: {
  staleTime: 15_000, gcTime: 5 * 60_000, refetchOnWindowFocus: true,
  retry: (count, error) => !(error instanceof ApiError && [401, 403, 409, 422].includes(error.status)) && count < 1,
}, mutations: { retry: false } } });
const root = document.getElementById('root');
if (!root) throw new Error('缺少应用挂载节点 #root');
let initialBookmarklet = readBookmarklet();

function SessionApp() {
  const [bookmarklet] = useState(initialBookmarklet);
  // SessionBoundary remounts this subtree on identity changes. Never replay a previous user's draft.
  useEffect(() => { initialBookmarklet = null; }, []);
  if (bookmarklet?.pairing) return <QuickAdd draft={bookmarklet.draft} pairing={bookmarklet.pairing} />;
  return (
    <AutomaticIconsProvider>
      <ContextMenuProvider><App quickAdd={bookmarklet?.draft} /></ContextMenuProvider>
    </AutomaticIconsProvider>
  );
}

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SessionBoundary><SessionApp /></SessionBoundary>
    </QueryClientProvider>
  </StrictMode>,
);
