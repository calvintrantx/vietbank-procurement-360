import { describe, expect, it } from 'vitest';
import { computeSavings, evaluateQuotes, FINANCIAL_DICTIONARY } from '../../src/modules/rfq/evaluation.js';

// Phase MN-4a: đánh giá TCO / trọng số và Savings / Cost Avoidance (hàm thuần, BigInt).
describe('evaluateQuotes', () => {
  it('LOWEST_PRICE ranks by TCO (price after VAT + other lifecycle costs), not by price alone', () => {
    const r = evaluateQuotes([
      { vendor_id: 'a', total_amount: '1000.00', other_costs: '0', technical_score: null },
      { vendor_id: 'b', total_amount: '900.00', other_costs: '300.00', technical_score: null },
      { vendor_id: 'c', total_amount: '1100.00', other_costs: '0', technical_score: null },
    ], 'LOWEST_PRICE', '0', '100');
    expect(r.complete).toBe(true);
    expect(r.rows.map((x) => x.vendor_id)).toEqual(['a', 'c', 'b']);
    expect(r.rows.map((x) => x.tco)).toEqual(['1000.00', '1100.00', '1200.00']);
    // 1000/1100 = 90.909 -> 90.91; 1000/1200 = 83.333 -> 83.33
    expect(r.rows.map((x) => x.commercial_score)).toEqual(['100.00', '90.91', '83.33']);
    expect(r.recommended_vendor_id).toBe('a');
    expect(r.rows.every((x) => x.weighted_score === null)).toBe(true);
  });

  it('WEIGHTED combines technical and commercial scores and is incomplete until every vendor is scored', () => {
    const quotes = [
      { vendor_id: 'v0', total_amount: '950.00', other_costs: '0', technical_score: '50' },
      { vendor_id: 'v1', total_amount: '900.00', other_costs: '300.00', technical_score: '90' },
      { vendor_id: 'v2', total_amount: '1050.00', other_costs: '0', technical_score: null as string | null },
    ];
    const partial = evaluateQuotes(quotes, 'WEIGHTED', '40', '60');
    expect(partial.complete).toBe(false);
    expect(partial.recommended_vendor_id).toBeNull();
    expect(partial.rows.find((x) => x.vendor_id === 'v2')!.weighted_score).toBeNull();

    quotes[2].technical_score = '80';
    const r = evaluateQuotes(quotes, 'WEIGHTED', '40', '60');
    // TM: v0 100, v1 950/1200 = 79.17, v2 950/1050 = 90.48. Tổng: v0 0.4*50+0.6*100 = 80; v1 36+47.50 = 83.50; v2 32+54.29 = 86.29
    expect(r.complete).toBe(true);
    expect(r.rows.map((x) => [x.vendor_id, x.commercial_score, x.weighted_score, x.rank])).toEqual([
      ['v2', '90.48', '86.29', 1], ['v1', '79.17', '83.50', 2], ['v0', '100.00', '80.00', 3],
    ]);
    expect(r.recommended_vendor_id).toBe('v2');
  });

  it('breaks ties by lower TCO then vendor id; empty input is complete with no recommendation', () => {
    const r = evaluateQuotes([
      { vendor_id: 'z', total_amount: '500', other_costs: '0', technical_score: null },
      { vendor_id: 'y', total_amount: '500', other_costs: '0', technical_score: null },
    ], 'LOWEST_PRICE', '0', '100');
    expect(r.rows.map((x) => x.vendor_id)).toEqual(['y', 'z']);
    expect(evaluateQuotes([], 'WEIGHTED', '50', '50')).toEqual({ complete: true, recommended_vendor_id: null, rows: [] });
  });
});

describe('computeSavings', () => {
  it('separates negotiated savings from cost avoidance and never reports negatives', () => {
    const s = computeSavings({ awarded_initial_total: '1100.00', awarded_final_total: '1050.00', initial_totals: ['1000.00', '900.00', '1100.00'], budget_vnd: null, currency: 'VND' });
    expect(s.negotiated_savings).toBe('50.00');
    expect(s.negotiated_savings_pct).toBe('4.55');
    expect(s.average_initial_quote).toBe('1000.00');
    // bình quân 1000 < giá chốt 1050: không có chi phí tránh được (không ghi âm)
    expect(s.cost_avoidance).toBe('0.00');
    expect(s.cost_avoidance_pct).toBe('0.00');
    expect(s.budget_variance).toBeNull();
  });

  it('cost avoidance from competition; budget variance only for VND and never counted as savings', () => {
    const s = computeSavings({ awarded_initial_total: '800000000', awarded_final_total: '800000000', initial_totals: ['800000000', '1000000000', '1200000000'], budget_vnd: '1500000000', currency: 'VND' });
    expect(s.negotiated_savings).toBe('0.00');
    expect(s.cost_avoidance).toBe('200000000.00');
    expect(s.cost_avoidance_pct).toBe('20.00');
    expect(s.budget_variance).toBe('700000000.00');
    const usd = computeSavings({ awarded_initial_total: '100', awarded_final_total: '90', initial_totals: ['100'], budget_vnd: '1500000000', currency: 'USD' });
    expect(usd.budget_variance).toBeNull();
    expect(usd.negotiated_savings).toBe('10.00');
  });

  it('dictionary documents every computed figure', () => {
    expect(FINANCIAL_DICTIONARY.map((d) => d.key)).toEqual(['tco', 'commercial_score', 'weighted_score', 'initial_quote', 'final_price', 'negotiated_savings', 'cost_avoidance', 'benchmark', 'budget_variance']);
    expect(FINANCIAL_DICTIONARY.every((d) => d.formula && d.source && d.unit)).toBe(true);
  });
});
