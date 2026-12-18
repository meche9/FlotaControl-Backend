import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  HttpCode,
  HttpStatus,
  HttpException,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ProformasService } from './proformas.service.js';
import {
  ConfirmProformaDto,
  CreateProformaDetalleDto,
  CreateProformaDto,
} from './dto/create-proforma.dto.js';
import {
  UpdateProformaDetalleDto,
  UpdateProformaDto,
  UpdateProformaEstadoDto,
} from './dto/update-proforma.dto.js';

@Controller('proformas')
export class ProformasController {
  constructor(private readonly proformasService: ProformasService) {}

  @Post('preview')
  @UseInterceptors(FileInterceptor('file'))
  async previewProforma(@UploadedFile() file: any) {
    if (!file) {
      throw new HttpException('No se ha adjuntado ningún archivo.', HttpStatus.BAD_REQUEST);
    }

    const filename = (file.originalname || '').toLowerCase();
    const isPdf = filename.endsWith('.pdf') || file.mimetype === 'application/pdf';

    if (!isPdf) {
      throw new HttpException(
        'El archivo adjunto debe ser de formato PDF (.pdf).',
        HttpStatus.BAD_REQUEST,
      );
    }

    return await this.proformasService.getProformaPreview(file);
  }

  @Post('confirm')
  @HttpCode(HttpStatus.CREATED)
  async confirmProforma(@Body() confirmProformaDto: ConfirmProformaDto) {
    return await this.proformasService.saveConfirmedProforma(confirmProformaDto);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@Body() createProformaDto: CreateProformaDto) {
    return this.proformasService.create(createProformaDto);
  }

  @Get()
  findAll(
    @Query('idCliente') idCliente?: string,
    @Query('estado') estado?: string,
    @Query('fechaInicio') fechaInicio?: string,
    @Query('fechaFin') fechaFin?: string,
    @Query('nroProforma') nroProforma?: string,
    @Query('nroFactura') nroFactura?: string,
  ) {
    return this.proformasService.findAll({
      idCliente,
      estado,
      fechaInicio,
      fechaFin,
      nroProforma,
      nroFactura,
    });
  }

  @Patch('detalles/:idDetalle')
  actualizarDetalle(
    @Param('idDetalle') idDetalle: string,
    @Body() dto: UpdateProformaDetalleDto,
  ) {
    return this.proformasService.actualizarDetalle(idDetalle, dto);
  }

  @Delete('detalles/:idDetalle')
  eliminarDetalle(@Param('idDetalle') idDetalle: string) {
    return this.proformasService.eliminarDetalle(idDetalle);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.proformasService.findOne(id);
  }

  @Patch(':id/estado')
  actualizarEstado(@Param('id') id: string, @Body() dto: UpdateProformaEstadoDto) {
    return this.proformasService.actualizarEstado(id, dto);
  }

  @Post(':id/detalles')
  @HttpCode(HttpStatus.CREATED)
  agregarDetalle(@Param('id') id: string, @Body() dto: CreateProformaDetalleDto) {
    return this.proformasService.agregarDetalle(id, dto);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() updateProformaDto: UpdateProformaDto) {
    return this.proformasService.update(id, updateProformaDto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('id') id: string) {
    return this.proformasService.remove(id);
  }
}
