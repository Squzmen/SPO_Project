import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickBrandEffect } from '../public/brand-animation.js';

test('Ten-second lottery chooses one effect or no effect',()=>{
  assert.equal(pickBrandEffect(0),null);
  assert.equal(pickBrandEffect(.24),null);
  assert.equal(pickBrandEffect(.25),'pulse');
  assert.equal(pickBrandEffect(.5),'dots');
  assert.equal(pickBrandEffect(.75),'question');
  assert.equal(pickBrandEffect(.999),'question');
});
