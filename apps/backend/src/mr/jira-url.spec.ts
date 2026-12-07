/// <reference types="jest" />
import { parseJiraUrl, JiraUrlError } from './jira-url';

describe('parseJiraUrl', () => {
  const allowedHosts = new Set(['tx-tech.atlassian.net']);

  it('parses new /jira/browse/<KEY> URLs', () => {
    expect(
      parseJiraUrl(
        'https://tx-tech.atlassian.net/jira/browse/CORE-35795',
        allowedHosts,
      ),
    ).toEqual({
      host: 'tx-tech.atlassian.net',
      projectKey: 'CORE',
      issueNumber: 35795,
      issueKey: 'CORE-35795',
      canonicalUrl: 'https://tx-tech.atlassian.net/browse/CORE-35795',
    });
  });

  it('parses legacy /browse/<KEY> URLs', () => {
    expect(
      parseJiraUrl(
        'https://tx-tech.atlassian.net/browse/CORE-35795',
        allowedHosts,
      ),
    ).toEqual({
      host: 'tx-tech.atlassian.net',
      projectKey: 'CORE',
      issueNumber: 35795,
      issueKey: 'CORE-35795',
      canonicalUrl: 'https://tx-tech.atlassian.net/browse/CORE-35795',
    });
  });

  it('normalizes lowercase keys and allows trailing slash, query string, and hash', () => {
    expect(
      parseJiraUrl(
        '  https://TX-TECH.atlassian.net/jira/browse/core-123/?focusedCommentId=42#comment-42  ',
        allowedHosts,
      ),
    ).toEqual({
      host: 'tx-tech.atlassian.net',
      projectKey: 'CORE',
      issueNumber: 123,
      issueKey: 'CORE-123',
      canonicalUrl: 'https://tx-tech.atlassian.net/browse/CORE-123',
    });
  });

  const expectJiraUrlError = (url: string, expectedCode: string) => {
    let caught: unknown;
    try {
      parseJiraUrl(url, allowedHosts);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(JiraUrlError);
    expect((caught as JiraUrlError).code).toBe(expectedCode);
  };

  it('rejects unsupported path prefixes and nested paths', () => {
    const invalidUrls = [
      'https://tx-tech.atlassian.net/other/browse/CORE-123',
      'https://tx-tech.atlassian.net/jira/jira/browse/CORE-123',
      'https://tx-tech.atlassian.net/jira/browse/CORE-123/extra',
      'https://tx-tech.atlassian.net/jira/software/projects/CORE/boards/1',
    ];

    for (const url of invalidUrls) {
      expectJiraUrlError(url, 'INVALID_URL');
    }
  });

  it('rejects non-HTTPS URLs and disallowed hosts', () => {
    expectJiraUrlError(
      'http://tx-tech.atlassian.net/jira/browse/CORE-123',
      'INVALID_URL',
    );
    expectJiraUrlError(
      'https://evil.example.com/jira/browse/CORE-123',
      'HOST_NOT_ALLOWED',
    );
  });
});
