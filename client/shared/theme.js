const STORAGE_KEY = 'nooscope:theme';

export function getTheme() {
    try {
        return localStorage.getItem(STORAGE_KEY) === 'light' ? 'light' : 'dark';
    } catch {
        return 'dark';
    }
}

export function applyTheme(theme) {
    const next = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
        localStorage.setItem(STORAGE_KEY, next);
    } catch { /* ignore storage errors */ }

    const btn = document.getElementById('theme-toggle');
    if (btn) {
        btn.textContent = next === 'dark' ? '◐ Light' : '◑ Dark';
        btn.setAttribute('aria-label', next === 'dark' ? 'Switch to light optical plate' : 'Switch to dark optical bench');
    }
    return next;
}

export function initThemeToggle() {
    applyTheme(getTheme());
    const btn = document.getElementById('theme-toggle');
    btn?.addEventListener('click', () => {
        applyTheme(getTheme() === 'dark' ? 'light' : 'dark');
    });
}
