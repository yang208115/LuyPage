try {
  const stored = localStorage.getItem('color-scheme');
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    if (stored === 'dark') meta.content = 'dark';
    else if (stored === 'system') meta.content = 'light dark';
    else meta.content = 'light';
  }
} catch {}
