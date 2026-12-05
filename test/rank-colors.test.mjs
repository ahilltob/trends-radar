import test from 'node:test';
import assert from 'node:assert/strict';
import {rankBands,rankColor} from '../public/rank-colors.mjs';

test('absolute feed positions use the six legend bands with a neutral unlisted state', () => {
  const examples=[[1],[2,3],[4,10],[11,20],[21,35],[36,50,100]];
  for(const [i,positions] of examples.entries()){
    for(const rank of positions)assert.equal(rankColor(rank),rankBands[i].color);
  }
  assert.equal(new Set(rankBands.map(band=>band.color)).size,6);
  for(const unknown of [undefined,null,0,-1,1.5,Infinity])assert.equal(rankColor(unknown),null);
});
