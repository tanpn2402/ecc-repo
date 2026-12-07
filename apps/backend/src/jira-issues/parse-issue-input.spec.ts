/// <reference types="jest" />
import { parseJiraIssueInput, JiraIssueInputError } from './parse-issue-input';

describe('parseJiraIssueInput', () => {
  const allowedHosts = new Set(['tx-tech.atlassian.net']);

  it('extracts issue key from /jira/browse/<KEY> URL', () => {
    expect(
      parseJiraIssueInput(
        'https://tx-tech.atlassian.net/jira/browse/CORE-35795',
        allowedHosts,
      ),
    ).toBe('CORE-35795');
  });

  it('extracts issue key from legacy /browse/<KEY> URL', () => {
    expect(
      parseJiraIssueInput(
        'https://tx-tech.atlassian.net/browse/core-35795?focusedCommentId=1',
        allowedHosts,
      ),
    ).toBe('CORE-35795');
  });

  it('accepts and normalizes bare issue keys', () => {
    expect(parseJiraIssueInput('  core-1234  ', allowedHosts)).toBe(
      'CORE-1234',
    );
  });

  it('throws JiraIssueInputError on empty input, unsupported path, or disallowed host', () => {
    const expectInputError = (input: string, expectedCode: string) => {
      let caught: unknown;
      try {
        parseJiraIssueInput(input, allowedHosts);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(JiraIssueInputError);
      expect((caught as JiraIssueInputError).code).toBe(expectedCode);
    };

    expectInputError('   ', 'EMPTY_INPUT');
    expectInputError(
      'https://tx-tech.atlassian.net/other/browse/CORE-123',
      'INVALID_URL',
    );
    expectInputError(
      'https://evil.example.com/jira/browse/CORE-123',
      'HOST_NOT_ALLOWED',
    );
  });
});
