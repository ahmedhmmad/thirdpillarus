import type { INestApplication } from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AUTHENTICATED_KEY, PERMISSION_KEY, PUBLIC_KEY } from './permission';

export interface RouteInfo {
  controller: string;
  handler: string;
  method: number;
  path: string;
  hasPermission: boolean;
  isPublic: boolean;
  isAuthenticated: boolean;
}

/** Walks every controller handler registered in the Nest container. */
export function listRoutes(app: INestApplication): RouteInfo[] {
  const discovery = app.get(DiscoveryService);
  const scanner = new MetadataScanner();
  const out: RouteInfo[] = [];
  for (const w of discovery.getControllers()) {
    const instance = w.instance as object | undefined;
    if (!instance || !w.metatype) continue;
    const proto = Object.getPrototypeOf(instance) as object;
    const base = String(Reflect.getMetadata(PATH_METADATA, w.metatype) ?? '');
    for (const name of scanner.getAllMethodNames(proto)) {
      const fn = (proto as Record<string, unknown>)[name] as object;
      const method = Reflect.getMetadata(METHOD_METADATA, fn) as number | undefined;
      if (method === undefined) continue;
      out.push({
        controller: w.metatype.name,
        handler: name,
        method,
        path: `${base}/${String(Reflect.getMetadata(PATH_METADATA, fn) ?? '')}`,
        hasPermission: Reflect.getMetadata(PERMISSION_KEY, fn) !== undefined,
        isPublic: Reflect.getMetadata(PUBLIC_KEY, fn) === true,
        isAuthenticated: Reflect.getMetadata(AUTHENTICATED_KEY, fn) === true,
      });
    }
  }
  return out;
}


export function findUnguardedRoutes(routes: RouteInfo[]): string[] {
  return routes.filter((r) => !r.hasPermission && !r.isPublic && !r.isAuthenticated).map((r) => `${r.controller}.${r.handler}`);
}
