import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(import.meta.dirname, '..');

const auction = require(path.join(rootDir, 'extension', 'content', 'content_auction.js'));
const bids = require(path.join(rootDir, 'extension', 'content', 'content_bids.js'));
const selectors = require(path.join(rootDir, 'extension', 'config', 'selectors.js'));

const baseArmedState = {
  isArmed: true,
  armedRaNumber: 'GEM/2026/R/908877',
  floorPrice: 485000,
  decrementType: 'fixed',
  decrementValue: 500,
  triggerWindowSec: 60
};

test('Auction Guard: blocks when L1 == floorPrice', () => {
  const res = auction.evaluateBidGuardrail(baseArmedState, {
    raNumber: 'GEM/2026/R/908877',
    currentL1: 485000,
    isUserL1: false,
    remainingSeconds: 45
  });
  assert.equal(res.allowed, false);
  assert.equal(res.reason, 'FLOOR_BREACH');
  assert.equal(res.isFloorBreach, true);
});

test('Auction Guard: blocks when L1 - step < floorPrice', () => {
  const res = auction.evaluateBidGuardrail(baseArmedState, {
    raNumber: 'GEM/2026/R/908877',
    currentL1: 485300,
    isUserL1: false,
    remainingSeconds: 45
  });
  assert.equal(res.allowed, false);
  assert.equal(res.reason, 'FLOOR_BREACH');
  assert.equal(res.isFloorBreach, true);
  assert.equal(res.nextBid, 484800);
});

test('Auction Guard: blocks when L1 is "--" (non-numeric)', () => {
  const parsedL1 = auction.parseRupeeAmount('--');
  assert.equal(Number.isNaN(parsedL1), true);
  const res = auction.evaluateBidGuardrail(baseArmedState, {
    raNumber: 'GEM/2026/R/908877',
    currentL1: parsedL1,
    isUserL1: false,
    remainingSeconds: 45
  });
  assert.equal(res.allowed, false);
  assert.equal(res.reason, 'INVALID_L1');
});

test('Auction Guard: blocks when remainingSeconds <= 3', () => {
  for (const sec of [3, 2, 1, 0]) {
    const res = auction.evaluateBidGuardrail(baseArmedState, {
      raNumber: 'GEM/2026/R/908877',
      currentL1: 490000,
      isUserL1: false,
      remainingSeconds: sec
    });
    assert.equal(res.allowed, false);
    assert.equal(res.reason, 'TOO_CLOSE_TO_END');
  }
});

test('Auction Guard: does nothing when User == L1', () => {
  const res = auction.evaluateBidGuardrail(baseArmedState, {
    raNumber: 'GEM/2026/R/908877',
    currentL1: 490000,
    isUserL1: true,
    remainingSeconds: 30
  });
  assert.equal(res.allowed, false);
  assert.equal(res.reason, 'ALREADY_L1');
});

test('Auction Guard: blocks when disarmed or RA mismatched or outside window', () => {
  assert.equal(
    auction.evaluateBidGuardrail({ ...baseArmedState, isArmed: false }, {
      raNumber: 'GEM/2026/R/908877', currentL1: 490000, isUserL1: false, remainingSeconds: 30
    }).reason,
    'NOT_ARMED'
  );
  assert.equal(
    auction.evaluateBidGuardrail(baseArmedState, {
      raNumber: 'GEM/2026/R/999999', currentL1: 490000, isUserL1: false, remainingSeconds: 30
    }).reason,
    'RA_NUMBER_MISMATCH'
  );
  assert.equal(
    auction.evaluateBidGuardrail(baseArmedState, {
      raNumber: 'GEM/2026/R/908877', currentL1: 490000, isUserL1: false, remainingSeconds: 120
    }).reason,
    'OUTSIDE_TRIGGER_WINDOW'
  );
});

test('Auction Guard: allows valid fixed and percentage decrements including exact floor match', () => {
  const fixedExactFloor = auction.evaluateBidGuardrail(baseArmedState, {
    raNumber: 'GEM/2026/R/908877',
    currentL1: 485500,
    isUserL1: false,
    remainingSeconds: 45
  });
  assert.equal(fixedExactFloor.allowed, true);
  assert.equal(fixedExactFloor.nextBid, 485000);

  const pctRes = auction.evaluateBidGuardrail(
    { ...baseArmedState, decrementType: 'percent', decrementValue: 1, floorPrice: 400000 },
    { raNumber: 'GEM/2026/R/908877', currentL1: 500000, isUserL1: false, remainingSeconds: 45 }
  );
  assert.equal(pctRes.allowed, true);
  assert.equal(pctRes.nextBid, 495000);
});

test('Auction helpers: parseRupeeAmount and parseRemainingSeconds', () => {
  assert.equal(auction.parseRupeeAmount('₹4,85,500.00'), 485500);
  assert.equal(auction.parseRupeeAmount('Rs. 1,25,000'), 125000);
  assert.equal(auction.parseRemainingSeconds('00:01:30'), 90);
  assert.equal(auction.parseRemainingSeconds('02:15'), 135);
  assert.equal(auction.parseRemainingSeconds('1h 2m 5s'), 3725);
});

test('Selectors: schema validation and deep merge', () => {
  assert.equal(selectors.validateSelectorsSchema({ bidsList: { card: ['.my-card'] } }).valid, true);
  assert.equal(selectors.validateSelectorsSchema({ unknownKey: {} }).valid, false);
  const merged = selectors.deepMergeSelectors(selectors.DEFAULT_SELECTORS, {
    bidsList: { card: ['.custom-card'] }
  });
  assert.deepEqual(merged.bidsList.card, ['.custom-card']);
  assert.ok(merged.auction.raNumber.length > 0);
});

test('Bids CSV export includes UTF-8 BOM and proper escaping', () => {
  const csv = bids.buildIndexCsv([
    {
      bid_number: 'GEM/2026/B/1001001',
      bid_type: 'BID',
      items_summary: 'Desktop, All-in-One "Pro"',
      quantity: '25',
      buyer_department: 'Ministry of Defence',
      start_date: '10-12-2026',
      end_date: '24-12-2026',
      pdf_url: 'https://bidplus.gem.gov.in/showbidDocument/1001001'
    }
  ]);
  assert.equal(csv.startsWith('\uFEFF'), true);
  assert.match(csv, /"Desktop, All-in-One ""Pro"""/);
});

test('Security & Manifest V3 static verification', () => {
  const extDir = path.join(rootDir, 'extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.host_permissions, ['https://*.gem.gov.in/*']);
  assert.deepEqual(manifest.permissions, [
    'storage', 'downloads', 'activeTab', 'scripting', 'notifications', 'alarms'
  ]);
  assert.equal(manifest.content_security_policy.extension_pages, "script-src 'self'; object-src 'self'");

  // Verify zero non-gem.gov.in http URLs anywhere in extension/
  const walk = (dir) => {
    let files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) files = files.concat(walk(full));
      else if (/\.(js|html|css|json)$/i.test(entry.name)) files.push(full);
    }
    return files;
  };

  for (const file of walk(extDir)) {
    const content = fs.readFileSync(file, 'utf8');
    const matches = content.match(/https?:\/\/[^\s"'`<>)]+/gi) || [];
    for (const url of matches) {
      assert.match(url, /^https:\/\/(\*\.|bidplus\.)?gem\.gov\.in/i, `Unexpected URL in ${file}: ${url}`);
    }
    assert.equal(/\beval\s*\(/.test(content), false, `Forbidden eval() in ${file}`);
  }
});
