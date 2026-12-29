// Runs before the page paints: a player who already holds a session skips the landing (the app shows it again if the session turns out to be dead).
try {
  if (localStorage.getItem('tp-token')) document.documentElement.classList.add('has-session');
} catch { /* storage unavailable: show the landing */ }
