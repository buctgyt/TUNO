// Original decorative artwork. The live plots continue to read measured frames only.
const paths = {
  home: 'M3 11 12 3l9 8v9h-6v-6H9v6H3z',
  music: 'M9 17V6l12-3v11M9 10l12-3M9 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0M21 14a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0',
  pitch: 'M2 12h4l3-8 4 16 3-12 2 4h4',
  mic: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1M12 19v3m-3 0h6',
  monitor: 'M4 4h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM8 21h8m-4-4v4',
  wave: 'M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4',
  settings: 'M9 4 10 2h4l1 2 2 1 2-.3 2 3.5-1.4 2V14l1.4 2-2 3.4-2-.4-2 1-1 2h-4l-1-2-2-1-2 .4L3 16l1.4-2v-4L3 8l2-3.3L7 5ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  next: 'm9 5 7 7-7 7',
  enter: 'M6 18 18 6M7 6h11v11',
  play: 'M6 4 20 12 6 20Z',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'
}

function ribbon() {
  const lines = []
  for (let i=0; i<72; i++) {
    const t = i/71
    const d = `M-12 145 C100 ${155-70*t} 117 ${60+230*t} 239 ${133+6*t}
      S392 ${-78+374*t} 506 ${83+64*t} S627 ${267-254*t} 770 ${49+160*t}`
    lines.push(`<path d="${d}" opacity="${.26+.53*(1-t)**4}" />`)
  }
  return `<svg viewBox="0 0 740 270" preserveAspectRatio="none" fill="none">
    <defs>
      <linearGradient id="silk"><stop stop-color="#64e7db" stop-opacity="0"/>
        <stop offset=".36" stop-color="#54ffda"/><stop offset=".65" stop-color="#66cfff"/>
        <stop offset=".9" stop-color="#b09aff"/><stop offset="1" stop-color="#e0c7ff"/></linearGradient>
      <pattern id="dots" width="18" height="18" patternUnits="userSpaceOnUse">
        <circle cx="1" cy="1" r=".85" fill="#d5fff9" opacity=".12"/></pattern>
    </defs>
    <rect width="100%" height="100%" fill="url(#dots)"/>
    <g stroke="url(#silk)" stroke-width="1.15">${lines.join('')}</g>
  </svg>`
}

export function decorateWorkspace() {
  for (const target of document.querySelectorAll('[data-icon]')) {
    target.setAttribute('aria-hidden','true')
    target.innerHTML = `<svg viewBox="0 0 24 24"><path d="${paths[target.dataset.icon]}"/></svg>`
  }
  document.querySelector('#home-page .ribbon').innerHTML = ribbon()
}
