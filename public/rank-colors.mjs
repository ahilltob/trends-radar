// Feed positions use the same breakpoints for every source and geography.
export const rankBands = [
  {max:1, label:'#1', color:'#ff655e'},
  {max:3, label:'2–3', color:'#ff9457'},
  {max:10, label:'4–10', color:'#efc35e'},
  {max:20, label:'11–20', color:'#82cbdc'},
  {max:35, label:'21–35', color:'#559fea'},
  {max:Infinity, label:'36+', color:'#487dd8'},
];

export function rankColor(rank) {
  if (!Number.isSafeInteger(rank) || rank <= 0) return null;
  return rankBands.find(band => rank <= band.max).color;
}
