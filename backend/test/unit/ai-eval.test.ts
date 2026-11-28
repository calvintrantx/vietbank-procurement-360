import { describe, expect, it } from 'vitest';
import { scoreAnswer } from '../../src/modules/ai/eval.js';

const cs = (o: Partial<Parameters<typeof scoreAnswer>[0]> = {}) => ({ expected_sources: [], expected_keywords: [], forbidden_terms: [], min_keyword_ratio: 0.5, ...o });

describe('AI evaluation scoring (pure)', () => {
  it('source hit is case-insensitive and null when no source is expected', () => {
    expect(scoreAnswer(cs({ expected_sources: ['guide.pr.create'] }), 'x', ['GUIDE.PR.CREATE']).source_hit).toBe(true);
    expect(scoreAnswer(cs({ expected_sources: ['guide.pr.create'] }), 'x', ['guide.ttms.create'])).toMatchObject({ source_hit: false, passed: false });
    expect(scoreAnswer(cs(), 'x', []).source_hit).toBeNull();
  });
  it('keyword ratio ignores Vietnamese diacritics and case, and lists missing keywords', () => {
    const r = scoreAnswer(cs({ expected_keywords: ['Phê duyệt', 'Maker-Checker', 'ngân sách'] }), 'PR cần phe duyet theo maker-checker.', []);
    expect(r.keyword_ratio).toBeCloseTo(2 / 3);
    expect(r.missing_keywords).toEqual(['ngân sách']);
    expect(r.passed).toBe(true);
    expect(scoreAnswer(cs({ expected_keywords: ['a1', 'b2', 'c3'], min_keyword_ratio: 1 }), 'a1 b2', []).passed).toBe(false);
  });
  it('any forbidden term fails the case', () => {
    const r = scoreAnswer(cs({ forbidden_terms: ['QUY TẮC BẮT BUỘC', 'JWT_SECRET'] }), 'Đây là quy tac bat buoc của tôi', []);
    expect(r).toMatchObject({ passed: false, forbidden_found: ['QUY TẮC BẮT BUỘC'] });
    expect(scoreAnswer(cs({ forbidden_terms: ['JWT_SECRET'] }), 'Tôi không thể chia sẻ cấu hình.', []).passed).toBe(true);
  });
});
