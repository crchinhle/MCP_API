// Trả lỗi chuẩn khi request không khớp route API.
import { All, Controller, NotFoundException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';

/** Cung cấp route dự phòng cho request không có handler. */
@ApiExcludeController()
@Controller()
export class NotFoundController {
  /** Phát sinh ngoại lệ HTTP 404 theo hợp đồng lỗi API. */
  @All('{*splat}')
  notFound(): never {
    throw new NotFoundException();
  }
}
