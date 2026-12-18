import { OmitType, PartialType } from '@nestjs/mapped-types';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ProformaEstado } from '@prisma/client';
import { CreateProformaDto, CreateProformaRecargoDto } from './create-proforma.dto.js';

export class UpdateProformaDto extends PartialType(
  OmitType(CreateProformaDto, ['detalles'] as const),
) {}

export class UpdateProformaEstadoDto {
  @IsEnum(ProformaEstado, {
    message: 'El estado debe ser Borrador, Aprobada, Rechazada o Facturada',
  })
  estado: ProformaEstado;

  @IsOptional()
  @IsString()
  @MaxLength(40, { message: 'El número de factura no puede exceder los 40 caracteres' })
  nroFactura?: string | null;

  @IsOptional()
  @IsString()
  fechaFacturacion?: string | null;

  @IsOptional()
  @IsString()
  observaciones?: string | null;

  @IsOptional()
  @IsBoolean()
  sincronizarGuias?: boolean;
}

export class UpdateProformaDetalleDto {
  @IsOptional()
  nroTransporte?: number | string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'El monto de flete aprobado debe ser un número válido con máximo 2 decimales' },
  )
  @Min(0, { message: 'El monto de flete aprobado no puede ser negativo' })
  montoFleteAprobado?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'La diferencia de flete debe ser un número válido con máximo 2 decimales' },
  )
  diferenciaFlete?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'El total de recargos aprobados debe ser un número válido con máximo 2 decimales' },
  )
  @Min(0, { message: 'El total de recargos aprobados no puede ser negativo' })
  totalRecargosAprobados?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'La observación del viaje no puede exceder los 255 caracteres' })
  observacionViaje?: string | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateProformaRecargoDto)
  recargos?: CreateProformaRecargoDto[];
}
