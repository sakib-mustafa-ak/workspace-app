import assert from 'node:assert/strict';
import 'reflect-metadata';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import request from 'supertest';

delete process.env.DATABASE_URL;
const requireDatabase = createRequire(
  new URL('../../../packages/database/package.json', import.meta.url),
);
const { PGlite } = requireDatabase('@electric-sql/pglite');
const { drizzle } = requireDatabase('drizzle-orm/pglite');
const schema = await import('../../../packages/database/dist/index.js');

const { DatabaseModule } = await import(
  '../dist/infrastructure/database/database.module.js'
);
const { AuthModule } = await import('../dist/modules/auth/auth.module.js');
const { AdminModule } = await import('../dist/modules/admin/admin.module.js');
const { JwtAuthGuard } = await import(
  '../dist/modules/auth/guards/jwt-auth.guard.js'
);
const { ResponseInterceptor } = await import(
  '../dist/common/interceptors/response.interceptor.js'
);
const { BusinessExceptionFilter } = await import(
  '../dist/common/filters/business-exception.filter.js'
);
const { EMAIL_DNS } = await import(
  '../dist/modules/auth/services/email-domain.service.js'
);
const { MAIL_PROVIDER } = await import(
  '../dist/modules/auth/mail/mail.provider.js'
);
const { TokenService } = await import(
  '../dist/modules/auth/services/token.service.js'
);

const database = new PGlite();
const db = drizzle(database);
const migrations = new URL(
  '../../../packages/database/src/migrations/',
  import.meta.url,
);
const journal = JSON.parse(
  await readFile(new URL('meta/_journal.json', migrations), 'utf8'),
);

function latestMailToken(mail) {
  const message = mail.snapshot().at(-1);
  assert.ok(message, 'Expected verification email in recorder');
  const match = message.text.match(/https?:\/\/\S+/);
  assert.ok(match, 'Expected verification URL in email text');
  return new URL(match[0]).searchParams.get('token');
}

try {
  for (const entry of journal.entries) {
    await database.exec(
      await readFile(new URL(`${entry.tag}.sql`, migrations), 'utf8'),
    );
  }

  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [
          () => ({
            app: {
              nodeEnv: 'test',
              port: 0,
              publicBaseUrl: 'http://127.0.0.1:3000',
              corsOrigins: ['http://127.0.0.1:3000'],
            },
            auth: {
              jwt: {
                access: {
                  secret: 'test-access-secret-at-least-32-chars!!',
                  ttlSeconds: 900,
                },
                refresh: {
                  secret: 'test-refresh-secret-at-least-32-chars!',
                  ttlSeconds: 3600,
                },
              },
            },
            mail: {
              provider: 'recorder',
              from: 'noreply@example.test',
              devInbox: false,
            },
          }),
        ],
      }),
      DatabaseModule,
      AuthModule,
      AdminModule,
    ],
    providers: [
      {
        provide: APP_GUARD,
        useClass: JwtAuthGuard,
      },
    ],
  })
    .overrideProvider(schema.DATABASE)
    .useValue(db)
    .overrideProvider(EMAIL_DNS)
    .useValue({ acceptsMail: async () => true })
    .compile();

  const app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );
  app.useGlobalFilters(new BusinessExceptionFilter());
  app.useGlobalInterceptors(new ResponseInterceptor());
  await app.init();

  try {
    const http = request(app.getHttpServer());
    const mail = app.get(MAIL_PROVIDER);
    const tokenService = app.get(TokenService);

    const alicePass = 'Initial-Pass-2026!';
    const bobPass = 'Bob-Admin-Pass-2026!';
    const rotatedPass = 'Rotated-Str0ng-2026!';

    // 1. Register & verify Alice and Bob
    const regAlice = await http
      .post('/api/v1/auth/register')
      .set('User-Agent', 'Mozilla/5.0 Firefox/125.0')
      .send({
        displayName: 'Alice',
        email: 'alice@example.test',
        password: alicePass,
      })
      .expect(201);
    assert.equal(regAlice.body.success, true);
    const aliceId = regAlice.body.data.user.id;
    const s1Tokens = regAlice.body.data.tokens;
    const aliceVerifyToken = latestMailToken(mail);
    await http
      .post('/api/v1/auth/verify-email')
      .send({ token: aliceVerifyToken })
      .expect(200);

    const regBob = await http
      .post('/api/v1/auth/register')
      .send({
        displayName: 'Bob',
        email: 'bob@example.test',
        password: bobPass,
      })
      .expect(201);
    const bobId = regBob.body.data.user.id;
    const bobTokens = regBob.body.data.tokens;
    const bobVerifyToken = latestMailToken(mail);
    await http
      .post('/api/v1/auth/verify-email')
      .send({ token: bobVerifyToken })
      .expect(200);

    // 2. Open second session for Alice
    const login2 = await http
      .post('/api/v1/auth/login')
      .set('User-Agent', 'Mozilla/5.0 Chrome/125.0')
      .send({ email: 'alice@example.test', password: alicePass })
      .expect(200);
    const s2Tokens = login2.body.data.tokens;

    // 3. List sessions: server-derived isCurrent, zero token/hash leaks
    const sessionsFromS1 = await http
      .get('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${s1Tokens.accessToken}`)
      .expect(200);
    assert.equal(sessionsFromS1.body.data.length, 2);
    const s1Row = sessionsFromS1.body.data.find((s) => s.isCurrent === true);
    const s2Row = sessionsFromS1.body.data.find((s) => s.isCurrent === false);
    assert.ok(s1Row && s2Row);
    assert.notEqual(s1Row.id, s2Row.id);
    for (const row of sessionsFromS1.body.data) {
      assert.equal('refreshTokenHash' in row, false);
      assert.equal('publicKeys' in row, false);
      assert.equal('passwordHash' in row, false);
    }

    const sessionsFromS2 = await http
      .get('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${s2Tokens.accessToken}`)
      .expect(200);
    assert.equal(
      sessionsFromS2.body.data.find((s) => s.isCurrent === true)?.id,
      s2Row.id,
    );

    // Cross-account revocation returns 404
    await http
      .delete(`/api/v1/auth/sessions/${s1Row.id}`)
      .set('Authorization', `Bearer ${bobTokens.accessToken}`)
      .expect(404);

    // 4. Revoke s2 via DELETE /auth/sessions/:id -> immediate 401 on access & refresh
    await http
      .delete(`/api/v1/auth/sessions/${s2Row.id}`)
      .set('Authorization', `Bearer ${s1Tokens.accessToken}`)
      .expect(204);

    const revokedAccessRes = await http
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${s2Tokens.accessToken}`)
      .expect(401);
    assert.equal(revokedAccessRes.body.error.code, 'AUTH.UNAUTHENTICATED');

    await http
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: s2Tokens.refreshToken })
      .expect(401);

    // s1 still works
    await http
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${s1Tokens.accessToken}`)
      .expect(200);

    // 5. Expired session rejected by JwtAuthGuard (401) and omitted from GET /auth/sessions
    const login3 = await http
      .post('/api/v1/auth/login')
      .send({ email: 'alice@example.test', password: alicePass })
      .expect(200);
    const s3Tokens = login3.body.data.tokens;
    const s3Verified = await tokenService.verifyAccessToken(
      s3Tokens.accessToken,
    );
    await database.query(
      "UPDATE sessions SET expires_at = NOW() - INTERVAL '5 minutes' WHERE id = $1",
      [s3Verified.sid],
    );

    const expiredRes = await http
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${s3Tokens.accessToken}`)
      .expect(401);
    assert.equal(expiredRes.body.error.code, 'AUTH.UNAUTHENTICATED');

    const sessionsAfterExpire = await http
      .get('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${s1Tokens.accessToken}`)
      .expect(200);
    assert.equal(sessionsAfterExpire.body.data.length, 1);
    assert.equal(sessionsAfterExpire.body.data[0].id, s1Row.id);

    // 6. Token without sid or impersonatorId fails closed (401)
    const bareToken = await tokenService.signAccessToken({
      sub: aliceId,
      role: 'USER',
    });
    const bareRes = await http
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${bareToken.token}`)
      .expect(401);
    assert.equal(bareRes.body.error.code, 'AUTH.UNAUTHENTICATED');

    // 7. Admin impersonation token (impersonatorId, no sid)
    await database.query('UPDATE users SET is_admin = true WHERE id = $1', [
      bobId,
    ]);
    const impRes = await http
      .post(`/api/v1/admin/users/${aliceId}/impersonate`)
      .set('Authorization', `Bearer ${bobTokens.accessToken}`)
      .expect(200);
    const impToken = impRes.body.data.token;

    // Works for normal reads while active admin exists
    const impMe = await http
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${impToken}`)
      .expect(200);
    assert.equal(impMe.body.data.id, aliceId);

    // Rejected with 403 AUTH.FORBIDDEN on session & password endpoints
    const impListErr = await http
      .get('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${impToken}`)
      .expect(403);
    assert.equal(impListErr.body.error.code, 'AUTH.FORBIDDEN');

    const impRevokeErr = await http
      .delete(`/api/v1/auth/sessions/${s1Row.id}`)
      .set('Authorization', `Bearer ${impToken}`)
      .expect(403);
    assert.equal(impRevokeErr.body.error.code, 'AUTH.FORBIDDEN');

    const impChangePwErr = await http
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${impToken}`)
      .send({ currentPassword: alicePass, newPassword: rotatedPass })
      .expect(403);
    assert.equal(impChangePwErr.body.error.code, 'AUTH.FORBIDDEN');

    // Fails 401 when impersonator is demoted
    await database.query('UPDATE users SET is_admin = false WHERE id = $1', [
      bobId,
    ]);
    const demotedImpRes = await http
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${impToken}`)
      .expect(401);
    assert.equal(demotedImpRes.body.error.code, 'AUTH.UNAUTHENTICATED');

    // Restore admin, verify works, then suspend impersonator -> fails 401
    await database.query('UPDATE users SET is_admin = true WHERE id = $1', [
      bobId,
    ]);
    await http
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${impToken}`)
      .expect(200);
    await database.query(
      "UPDATE users SET status = 'SUSPENDED' WHERE id = $1",
      [bobId],
    );
    const suspendedImpRes = await http
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${impToken}`)
      .expect(401);
    assert.equal(suspendedImpRes.body.error.code, 'AUTH.UNAUTHENTICATED');

    // 8. Change password: open another live session s4, verify errors & success
    const login4 = await http
      .post('/api/v1/auth/login')
      .send({ email: 'alice@example.test', password: alicePass })
      .expect(200);
    const s4Tokens = login4.body.data.tokens;
    const s4Verified = await tokenService.verifyAccessToken(
      s4Tokens.accessToken,
    );

    // Wrong current password -> 400 AUTH.INVALID_CURRENT_PASSWORD (does not kill session)
    const wrongCurrentRes = await http
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${s1Tokens.accessToken}`)
      .send({ currentPassword: 'Wrong-Current-2026!', newPassword: rotatedPass })
      .expect(400);
    assert.equal(
      wrongCurrentRes.body.error.code,
      'AUTH.INVALID_CURRENT_PASSWORD',
    );
    await http
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${s1Tokens.accessToken}`)
      .expect(200);

    // Weak new password -> 400
    await http
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${s1Tokens.accessToken}`)
      .send({ currentPassword: alicePass, newPassword: 'weak' })
      .expect(400);
    await http
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${s1Tokens.accessToken}`)
      .send({ currentPassword: alicePass, newPassword: 'NoSymbolsHere123' })
      .expect(400);

    // Strong new password -> 200, revokes all live sessions, rejects old access & refresh tokens
    const changeRes = await http
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${s1Tokens.accessToken}`)
      .send({ currentPassword: alicePass, newPassword: rotatedPass })
      .expect(200);
    assert.equal(changeRes.body.success, true);
    assert.equal(changeRes.body.data.requiresReauthentication, true);
    assert.ok(changeRes.body.data.revokedSessionIds.includes(s1Row.id));
    assert.ok(changeRes.body.data.revokedSessionIds.includes(s4Verified.sid));

    await http
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${s1Tokens.accessToken}`)
      .expect(401);
    await http
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${s4Tokens.accessToken}`)
      .expect(401);
    await http
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: s1Tokens.refreshToken })
      .expect(401);
    await http
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: s4Tokens.refreshToken })
      .expect(401);

    // Old password fails login, new password succeeds
    await http
      .post('/api/v1/auth/login')
      .send({ email: 'alice@example.test', password: alicePass })
      .expect(401);
    const relogin = await http
      .post('/api/v1/auth/login')
      .send({ email: 'alice@example.test', password: rotatedPass })
      .expect(200);
    await http
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${relogin.body.data.tokens.accessToken}`)
      .expect(200);

    console.log(
      'Auth sessions integration passed: change-password (400/403/200, hash rotation, mass session revocation), immediate JWT/refresh invalidation on revoke & expire, server-derived isCurrent, cross-account 404, and impersonation admin lifecycle.',
    );
  } finally {
    await app.close();
  }
} finally {
  await database.close();
}
