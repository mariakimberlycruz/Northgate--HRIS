import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";

/** OpenAPI 3.x document generated from the live routes, so tests and docs can never drift from the code. */
export function buildOpenApi(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle("Northgate HRIS API")
    .setVersion("1")
    .addBearerAuth()
    .build();
  return SwaggerModule.createDocument(app, config);
}
