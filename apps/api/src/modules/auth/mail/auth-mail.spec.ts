const mockSend = jest.fn();
jest.mock('resend', () => ({
  Resend: jest.fn().mockImplementation(() => ({ emails: { send: mockSend } })),
}));

// The repository's lightweight TypeScript transformer does not hoist mocks.
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import { ResendMailProvider } from './resend-mail.provider';
import { renderVerificationMail } from './verification.template';
import { renderPasswordResetMail } from './password-reset.template';

function assertAuthMailMarkup(
  rendered: { html: string; text: string },
  expected: { label: string; url: string },
) {
  expect(rendered.html).not.toMatch(/<\/[a-z]+\s*</i);
  const anchors = [
    ...rendered.html.matchAll(/<a\s+href="([^"]+)">([^<]+)<\/a><\/p>/g),
  ];
  expect(anchors).toHaveLength(1);
  expect(anchors[0]?.[1].replace(/&amp;/g, '&')).toBe(expected.url);
  expect(anchors[0]?.[2]).toBe(expected.label);

  const smallOpenCount = (rendered.html.match(/<small>/g) ?? []).length;
  const smallCloseCount = (rendered.html.match(/<\/small><\/p>/g) ?? []).length;
  expect(smallOpenCount).toBeGreaterThan(0);
  expect(smallCloseCount).toBe(smallOpenCount);
  expect(rendered.text).toContain(expected.url);
}

describe('authentication email', () => {
  beforeEach(() => jest.clearAllMocks());
  it.each([
    [
      'verification',
      renderVerificationMail({
        appBaseUrl: 'https://workspace.example.test',
        verifyPath: '/auth/verify-email',
        selector: 'sel_verify_1',
        verifier: 'ver_verify_secret',
        expiresInMinutes: 1440,
      }),
      {
        label: 'Verify my email',
        url: 'https://workspace.example.test/auth/verify-email?token=sel_verify_1.ver_verify_secret',
      },
    ],
    [
      'password reset',
      renderPasswordResetMail({
        appBaseUrl: 'https://workspace.example.test',
        resetPath: '/auth/reset-password',
        selector: 'sel_reset_1',
        verifier: 'ver_reset_secret',
        expiresInMinutes: 30,
      }),
      {
        label: 'Reset my password',
        url: 'https://workspace.example.test/auth/reset-password?token=sel_reset_1.ver_reset_secret',
      },
    ],
  ])(
    'renders well-formed %s anchor, closing tags, and plain-text URL',
    (_label, rendered, expected) => {
      assertAuthMailMarkup(rendered, expected);
    },
  );

  it.each([
    ['unclosed anchor tag', '</a></p>', '</a</p>'],
    ['unclosed small tag', '</small></p>', '</small</p>'],
  ])('catches %s regression (%s)', (_label, valid, malformed) => {
    const rendered = renderVerificationMail({
      appBaseUrl: 'https://workspace.example.test',
      verifyPath: '/auth/verify-email',
      selector: 'sel_verify_1',
      verifier: 'ver_verify_secret',
      expiresInMinutes: 1440,
    });
    expect(() =>
      assertAuthMailMarkup(
        { ...rendered, html: rendered.html.replace(valid, malformed) },
        {
          label: 'Verify my email',
          url: 'https://workspace.example.test/auth/verify-email?token=sel_verify_1.ver_verify_secret',
        },
      ),
    ).toThrow();
  });
  it.each([
    [
      'verification',
      renderVerificationMail({
        appBaseUrl: 'https://app.example.com',
        verifyPath: '/auth/verify-email',
        selector: 'selector',
        verifier: 'secret',
        expiresInMinutes: 1440,
      }),
    ],
    [
      'password reset',
      renderPasswordResetMail({
        appBaseUrl: 'https://app.example.com',
        resetPath: '/auth/reset-password',
        selector: 'selector',
        verifier: 'secret',
        expiresInMinutes: 30,
      }),
    ],
  ])('builds a %s link the web application understands', (_label, rendered) => {
    const match = rendered.text.match(/https:\/\/\S+/);
    expect(match).not.toBeNull();
    const url = new URL(match?.[0] ?? '');
    expect(url.searchParams.get('token')).toBe('selector.secret');
    expect(url.searchParams.has('verifier')).toBe(false);
    expect(rendered.html).toContain('token=selector.secret');
  });
  it('uses the server-only key and configured sender', async () => {
    mockSend.mockResolvedValue({ data: { id: 'mail-test' }, error: null });
    const provider = new ResendMailProvider(
      new ConfigService({
        mail: {
          apiKey: 're_test_only',
          from: 'Workspace <accounts@example.com>',
        },
      }),
    );
    const result = await provider.send({
      to: 'test@example.test',
      subject: 'Verify',
      text: 'Test',
    });
    expect(Resend).toHaveBeenCalledWith('re_test_only');
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Workspace <accounts@example.com>',
        to: 'test@example.test',
      }),
    );
    expect(result.messageId).toBe('mail-test');
  });
  it.each([
    {
      data: null,
      error: { name: 'validation_error', message: 'private provider details' },
    },
    { data: null, error: null },
  ])('never reports an unaccepted message as sent', async (response) => {
    mockSend.mockResolvedValue(response);
    const provider = new ResendMailProvider(
      new ConfigService({ mail: { apiKey: 're_test_only' } }),
    );
    await expect(
      provider.send({
        to: 'test@example.test',
        subject: 'Verify',
        text: 'Test',
      }),
    ).rejects.toThrow('temporarily unavailable');
  });
});
