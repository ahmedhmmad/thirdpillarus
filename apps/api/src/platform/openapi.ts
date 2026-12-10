import type { INestApplication } from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';

/**
 * esbuild/tsx do not emit design:paramtypes, which @nestjs/swagger reads unconditionally.
 * Define a neutral value (Object per parameter) where it is missing; body/query schemas
 * come from explicit @ApiBody/@ApiProperty decorators, not from reflected TS types.
 */
function ensureParamTypes(app: INestApplication): void {
  const scanner = new MetadataScanner();
  for (const w of app.get(DiscoveryService).getControllers()) {
    if (!w.instance) continue;
    const proto = Object.getPrototypeOf(w.instance) as Record<string, unknown>;
    for (const name of scanner.getAllMethodNames(proto)) {
      const fn = proto[name] as object & { length: number };
      if (Reflect.getMetadata('design:paramtypes', proto, name) === undefined) {
        Reflect.defineMetadata('design:paramtypes', Array.from({ length: fn.length }, () => Object), proto, name);
      }
    }
  }
}

export function buildOpenApi(app: INestApplication): OpenAPIObject {
  ensureParamTypes(app);
  const config = new DocumentBuilder()
    .setTitle('BMS API')
    .setVersion('1.0.0')
    .addApiKey({ type: 'apiKey', name: 'x-origin-secret', in: 'header' }, 'origin')
    .build();
  return SwaggerModule.createDocument(app, config);
}
