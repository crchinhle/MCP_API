// Tập trung cấu hình tài liệu OpenAPI cho API và lệnh xuất đặc tả.
import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

import { ApiErrorEnvelopeDto } from './api-error.dto.js';

const OPENAPI_CONFIG = new DocumentBuilder()
  .setTitle('Emukey API')
  .setDescription('Versioned API for the Emukey license platform')
  .setVersion('1.0.0')
  .addBearerAuth()
  .build();

/** Sinh đặc tả OpenAPI từ metadata của ứng dụng. */
export function createOpenApiDocument(app: INestApplication) {
  return SwaggerModule.createDocument(app, OPENAPI_CONFIG, {
    extraModels: [ApiErrorEnvelopeDto],
  });
}

/** Gắn tài liệu OpenAPI vào ứng dụng HTTP. */
export function configureOpenApi(app: INestApplication): void {
  SwaggerModule.setup('api/docs', app, () => createOpenApiDocument(app), {
    jsonDocumentUrl: 'api/v1/openapi.json',
  });
}
