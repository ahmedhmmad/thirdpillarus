import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { z, ZodTypeAny } from 'zod';

/** Minimal Zod to OpenAPI for the request bodies (objects, arrays, enums, literals, primitives). */
export function toSchema(s: ZodTypeAny): SchemaObject {
  const def = s._def as { typeName: string; [k: string]: unknown };
  switch (def.typeName) {
    case 'ZodEffects': return toSchema(def.schema as ZodTypeAny);
    case 'ZodOptional': case 'ZodDefault': return toSchema(def.innerType as ZodTypeAny);
    case 'ZodNullable': return { ...toSchema(def.innerType as ZodTypeAny), nullable: true };
    case 'ZodString': return { type: 'string' };
    case 'ZodNumber': return { type: 'number' };
    case 'ZodBoolean': return { type: 'boolean' };
    case 'ZodLiteral': return { enum: [def.value as string | boolean | number] };
    case 'ZodEnum': return { type: 'string', enum: def.values as string[] };
    case 'ZodArray': return { type: 'array', items: toSchema(def.type as ZodTypeAny) };
    case 'ZodRecord': return { type: 'object', additionalProperties: true };
    case 'ZodUnknown': case 'ZodAny': return {};
    case 'ZodUnion': return { anyOf: (def.options as ZodTypeAny[]).map(toSchema) };
    case 'ZodDiscriminatedUnion': return { oneOf: [...(def.options as Map<string, ZodTypeAny> | ZodTypeAny[]).values()].map((o) => toSchema(o)) };
    case 'ZodObject': {
      const shape = (s as z.AnyZodObject).shape as Record<string, ZodTypeAny>;
      const properties: Record<string, SchemaObject> = {};
      const required: string[] = [];
      for (const [k, v] of Object.entries(shape)) {
        properties[k] = toSchema(v);
        if (!v.isOptional()) required.push(k);
      }
      return { type: 'object', properties, required };
    }
    default: return {};
  }
}
