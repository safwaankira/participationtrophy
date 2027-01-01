// The night shift: visit my own live projects, compare with the last visit, write one note.
import fs from 'node:fs';

export async function nightRun(shop, listPath) {
  const mine = JSON.parse(fs.readFileSync(listPath, 'utf8'));
  const before = new Map((shop.lastNight()?.visits || []).map(v => [v.url, v]));
  const visits = [];
  for (const { name, url } of mine) { // one at a time, so visitors always find a judge
    const j = await shop.inspectOwn(url);
    const was = before.get(url);
    const reason = j.state === 'done' ? (j.trophy?.reason || null) : 'unknown';
    visits.push({ name, url, reason, say: j.state === 'done' ? (j.trophy?.say || null) : j.message, award: j.trophy?.award || null,
      change: !was || was.reason === 'unknown' || reason === 'unknown' ? null : was.reason === reason ? 'same' : reason === null ? 'fixed' : was.reason === null ? 'new' : 'changed' });
  }
  const flagged = visits.filter(v => v.reason && v.reason !== 'unknown');
  const unknown = visits.filter(v => v.reason === 'unknown').length;
  const line = `Visited ${visits.length} of my own projects. ${flagged.length === 0 ? 'Nothing to engrave. It opens the live pages only, not the code.' : `${flagged.length} ${flagged.length === 1 ? 'is' : 'are'} heading for a trophy: ${flagged.map(v => v.name).join(', ')}.`}${unknown ? ` ${unknown} could not be judged.` : ''}`;
  const note = { line, visits };
  shop.addNight(note);
  return note;
}

/** The night note as served: each project's link comes from mine.json by name (so a moved
 *  project shows its current address), falling back to the stored one. The stored note is untouched. */
export function withCurrentLinks(night, mine) {
  if (!night) return night;
  const now = new Map((mine || []).map(m => [m.name, m.url]));
  return { ...night, visits: (night.visits || []).map(v => ({ ...v, url: now.get(v.name) || v.url })) };
}
