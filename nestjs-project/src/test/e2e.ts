import * as argon2 from 'argon2';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module';
import { ChannelsService } from '../channels/channels.service';
import { DomainExceptionFilter } from '../common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../common/filters/validation-exception.filter';
import { User } from '../users/entities/user.entity';
import { useInternalStorageEndpointForClients } from './storage';

/**
 * Boots the full AppModule with the same global pipes/filters as main.ts.
 * Client-facing presigned URLs are signed for the in-network MinIO endpoint
 * so the test process (inside the container) can follow them.
 */
export async function createE2EApp(): Promise<INestApplication<App>> {
  useInternalStorageEndpointForClients();
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  await app.init();
  return app;
}

/** Login is rate limited; e2e suites reset the limiter between tests. */
export function resetThrottler(app: INestApplication): void {
  app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
}

export interface AuthenticatedUser {
  userId: string;
  channelId: string;
  accessToken: string;
}

/** Creates a confirmed user with a channel and logs in through the API. */
export async function createAuthenticatedUser(
  app: INestApplication<App>,
  email: string,
  password = 'password123',
): Promise<AuthenticatedUser> {
  const users = app.get(DataSource).getRepository(User);
  const user = await users.save(
    users.create({
      email,
      password: await argon2.hash(password),
      is_confirmed: true,
    }),
  );
  const channel = await app.get(ChannelsService).createChannel(user.id, email);

  const response = await request(app.getHttpServer())
    .post('/auth/login')
    .send({ email, password })
    .expect(200);
  const body = response.body as { access_token: string };

  return {
    userId: user.id,
    channelId: channel.id,
    accessToken: body.access_token,
  };
}
