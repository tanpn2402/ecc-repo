/// <reference types="jest" />
import { AnalysisService } from './analysis.service';

interface FakeAnalysisService {
  config: {
    mr: { jiraBaseUrl: string };
    analysis: { jiraKeyPrefixes: string[] };
  };
  detectJiraKeys: AnalysisService['detectJiraKeys'];
}

describe('AnalysisService.detectJiraKeys', () => {
  const makeService = (overrides?: {
    jiraBaseUrl?: string;
    jiraKeyPrefixes?: string[];
  }): Pick<AnalysisService, 'detectJiraKeys'> => {
    const fakeInstance = Object.create(
      AnalysisService.prototype,
    ) as FakeAnalysisService;
    fakeInstance.config = {
      mr: {
        jiraBaseUrl: overrides?.jiraBaseUrl ?? 'https://tx-tech.atlassian.net',
      },
      analysis: {
        jiraKeyPrefixes: overrides?.jiraKeyPrefixes ?? ['CORE', 'REQ'],
      },
    };
    return fakeInstance;
  };

  it('extracts Jira keys from /jira/browse/<KEY> URLs even for unconfigured prefixes', () => {
    const service = makeService();
    const text =
      'Please inspect https://tx-tech.atlassian.net/jira/browse/OPS-901?focusedCommentId=10';
    expect(service.detectJiraKeys(text)).toEqual(['OPS-901']);
  });

  it('extracts Jira keys from legacy /browse/<KEY> URLs', () => {
    const service = makeService();
    const text = 'Compare with https://tx-tech.atlassian.net/browse/OPS-902';
    expect(service.detectJiraKeys(text)).toEqual(['OPS-902']);
  });

  it('deduplicates keys across bare references and both URL formats', () => {
    const service = makeService();
    const text = [
      'Check CORE-100,',
      'https://tx-tech.atlassian.net/jira/browse/core-100,',
      'https://tx-tech.atlassian.net/browse/OPS-200,',
      'and https://tx-tech.atlassian.net/jira/browse/OPS-201.',
    ].join(' ');
    expect(service.detectJiraKeys(text)).toEqual([
      'CORE-100',
      'OPS-200',
      'OPS-201',
    ]);
  });

  it('ignores URLs from other hosts for unconfigured key prefixes', () => {
    const service = makeService();
    const text = 'See https://other.atlassian.net/jira/browse/OPS-903';
    expect(service.detectJiraKeys(text)).toEqual([]);
  });
});
