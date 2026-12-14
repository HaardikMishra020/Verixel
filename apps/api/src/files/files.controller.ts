import {
  BadRequestException, Controller, Get, Post, UnsupportedMediaTypeException, UploadedFile, UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { FilesService } from "./files.service";

const MAX_BYTES = 50 * 1024 * 1024;

@Controller("files")
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Post()
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_BYTES } }))
  async upload(@UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException("no file");
    const r = await this.files.upload(file.buffer, file.originalname, file.mimetype, null);
    if ("error" in r) throw new UnsupportedMediaTypeException(r.error);
    return r.file;
  }

  @Get()
  list() {
    return this.files.list();
  }
}
