import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { type NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import { AppModule } from './app.module';
import { corsByRoute, originGuard } from './common/http/origin-policy';
import { type Env } from './config/env.schema';

async function bootstrap(): Promise<void> {
  // rawBody: Razorpay webhooks are verified against the exact bytes received.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    rawBody: true,
  });
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  app.useLogger(logLevels(config.get('LOG_LEVEL', { infer: true })));
  app.enableShutdownHooks();
  // Client IPs for rate limits and admin login logs come from X-Forwarded-For
  // only when the API runs behind that many trusted proxies.
  const trustProxy = config.get('TRUST_PROXY', { infer: true });
  if (trustProxy > 0) app.set('trust proxy', trustProxy);
  // Swagger UI needs inline scripts, so the strict content policy is off while /docs is on.
  const docsOn = docsEnabled(config);
  app.use(helmet({ contentSecurityPolicy: docsOn ? false : undefined }));
  app.use(cookieParser());
  // Admin routes only from the admin app, the rest only from the web app (SEC-9).
  const listed = config.get('ADMIN_ORIGINS', { infer: true });
  const adminOrigins = listed.length
    ? listed
    : [new URL(config.get('ADMIN_APP_URL', { infer: true })).origin];
  app.enableCors(corsByRoute(config.get('CORS_ORIGINS', { infer: true }), adminOrigins));
  app.use(originGuard(adminOrigins));

  if (docsOn) {
    const openApi = new DocumentBuilder()
      .setTitle('Adsapp API')
      .setVersion('0.1.0')
      .addBearerAuth()
      .build();
    SwaggerModule.setup('docs', app, cleanupOpenApiDoc(SwaggerModule.createDocument(app, openApi)));
  }

  const port = config.get('PORT', { infer: true });
  await app.listen(port);
  Logger.log(
    `API listening on http://localhost:${port}${docsOn ? ' (docs at /docs)' : ''}`,
    'Bootstrap',
  );
}

/** The API docs show in development and test only, unless DOCS_ENABLED says otherwise. */
function docsEnabled(config: ConfigService<Env, true>): boolean {
  const flag = config.get('DOCS_ENABLED', { infer: true });
  if (flag !== undefined) return flag;
  const env = config.get('NODE_ENV', { infer: true });
  return env === 'development' || env === 'test';
}

function logLevels(level: Env['LOG_LEVEL']) {
  const all = ['error', 'warn', 'log', 'debug', 'verbose'] as const;
  return all.slice(0, all.indexOf(level) + 1);
}

void bootstrap();
