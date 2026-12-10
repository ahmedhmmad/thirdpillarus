import { Module, type DynamicModule } from '@nestjs/common';
import { PlatformModule, type PlatformOptions } from './platform/platform.module';

@Module({})
export class AppModule {
  static register(opts: PlatformOptions): DynamicModule {
    return { module: AppModule, imports: [PlatformModule.register(opts)] };
  }
}
