import {
  BadRequestException, Controller, Get, Post, Req, UnsupportedMediaTypeException, UploadedFile, UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { FilesService } from "./files.service";
import type { AuthedRequest } from "../auth/auth.guard";

const MAX_BYTES = 50 * 1024 * 1024;

@Controller("files")
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Post()
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_BYTES } }))
  async upload(@Req() req: AuthedRequest, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException("no file");
    const r = await this.files.upload(file.buffer, file.originalname, file.mimetype, req.user);
    if ("error" in r) throw new UnsupportedMediaTypeException(r.error);
    return r.file;
  }

  @Get()
  list() {
    return this.files.list();
  }
}
