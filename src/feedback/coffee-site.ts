import { coffeeLink } from './coffee'
import { SEEN_KEY } from './rules'

try {
  if (localStorage.getItem(SEEN_KEY) === null) localStorage.setItem(SEEN_KEY, String(Date.now()))
} catch { /* storage blocked */ }

for (const link of document.querySelectorAll('footer a[href="/feedback"]')) {
  link.after(document.createTextNode(' · '), coffeeLink('site'))
}
