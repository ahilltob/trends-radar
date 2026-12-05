const shapes = {
  radar:'<circle cx="12" cy="12" r="9"/><path d="M17.7 7a7 7 0 1 0 1.1 6.6M15.2 9.1a4.2 4.2 0 1 0 .8 5.4M12 12l8.5-8.5"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
  globe:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4.1" ry="9"/><path d="M3 12h18"/>',
  explore:'<circle cx="12" cy="12" r="8.8"/><path d="m15.8 8.2-2.2 5.4-5.4 2.2 2.2-5.4z"/>',
  activity:'<path d="M2 12h5l3-8 4 16 3-8h5"/>',
  help:'<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.6 2.6 0 0 1 5 .9c0 2.1-2.5 2-2.5 4M12 17h.01"/>',
  down:'<path d="m7 10 5 5 5-5"/>', right:'<path d="m9 6 6 6-6 6"/>',
  layers:'<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  map:'<path d="m3 5 6-2 6 3 6-2v15l-6 2-6-3-6 2zM9 3v15M15 6v15"/>',
  play:'<path d="M7 4.5v15L19 12z" fill="currentColor" stroke-linejoin="round"/>',
  pause:'<path d="M8 5v14m8-14v14" stroke-width="4"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6.5v5.7l3.8 2.1"/>',
  calendar:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4m8-4v4"/>',
  sliders:'<path d="M4 7h8m4 0h4M4 17h3m4 0h9"/><circle cx="14" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>',
  stack:'<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 10h16M8 14h4"/>',
  pin:'<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0z"/><circle cx="12" cy="10" r="2.5"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',minus:'<path d="M5 12h14"/>', fit:'<path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>', check:'<path d="m5 12 5 5L20 7"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 10.8V17M12 7h.01"/>',
  dish:'<path d="M3 10a11 11 0 0 0 11 11l5-5L8 5zM10 21H4m8-9 5-5m-1-3a5.5 5.5 0 0 1 4 4"/>',
  loop:'<path d="M4 10a8 8 0 1 1 1.3 7.2M4 4v6h6"/>',
  arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>',
  message:'<path d="M4 4h16v12H9l-5 4z"/>',
  list:'<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  x:'<path d="M4 3h4.2L20 21h-4.2z" stroke-width="1.6"/><path d="m19 3-6.7 7.8M4.4 21l7.4-8.7" stroke-width="1.6"/>',
  google:'<path fill="#4285F4" stroke="none" d="M21.8 12.2c0-.7-.1-1.4-.2-2.1H12v4h5.5a4.7 4.7 0 0 1-2 3v2.6h3.2c1.9-1.8 3.1-4.4 3.1-7.5z"/><path fill="#34A853" stroke="none" d="M12 22c2.7 0 5-1 6.7-2.4l-3.2-2.5c-.9.6-2.1 1-3.5 1-2.7 0-5-1.8-5.8-4.2H2.9v2.7A10.1 10.1 0 0 0 12 22z"/><path fill="#FBBC05" stroke="none" d="M6.2 13.9A6.2 6.2 0 0 1 6 12c0-.7.1-1.3.3-1.9V7.4H2.9A10 10 0 0 0 2 12c0 1.6.3 3.1 1 4.5z"/><path fill="#EA4335" stroke="none" d="M12 5.9c1.5 0 2.8.5 3.9 1.5l2.9-2.8A9.6 9.6 0 0 0 12 2a10.1 10.1 0 0 0-9.1 5.4l3.3 2.7C7 7.7 9.3 5.9 12 5.9z"/>'
};
export function icon(name, size=18) {
 return '<svg width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(shapes[name]||'')+'</svg>';
}
export function stampIcons(root=document) {
 for(const el of root.querySelectorAll('[data-icon]')) el.innerHTML=icon(el.dataset.icon, Number(el.dataset.size)||18);
}
