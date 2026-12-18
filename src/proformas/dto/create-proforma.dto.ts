import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ProformaEstado, RecargoAprobacion } from '@prisma/client';

export class CreateProformaRecargoDto {
  @IsOptional()
  @IsString()
  @MaxLength(36, { message: 'El ID de recargo no puede exceder los 36 caracteres' })
  idRecargo?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(36, { message: 'El ID de recargo del viaje no puede exceder los 36 caracteres' })
  idViajeRecargo?: string | null;

  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'El monto aprobado del recargo debe ser un número válido con máximo 2 decimales' },
  )
  @Min(0, { message: 'El monto aprobado del recargo no puede ser negativo' })
  montoTotalAprobado: number;

  @IsOptional()
  @IsEnum(RecargoAprobacion, {
    message: 'El estado de aprobación del recargo debe ser Aprobado, Aprobado_Parcial o Rechazado',
  })
  estadoAprobacion?: RecargoAprobacion;
}

export class CreateProformaDetalleDto {
  @IsString()
  @IsNotEmpty({ message: 'El ID de orden (guía de viaje) es obligatorio' })
  @MaxLength(36, { message: 'El ID de orden no puede exceder los 36 caracteres' })
  idOrden: string;

  @IsOptional()
  nroTransporte?: number | string;

  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'El monto de flete aprobado debe ser un número válido con máximo 2 decimales' },
  )
  @Min(0, { message: 'El monto de flete aprobado no puede ser negativo' })
  montoFleteAprobado: number;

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

export class CreateProformaDto {
  @IsString()
  @IsNotEmpty({ message: 'El número de proforma es obligatorio' })
  @MaxLength(50, { message: 'El número de proforma no puede exceder los 50 caracteres' })
  nroProforma: string;

  @IsString()
  @IsNotEmpty({ message: 'El cliente es obligatorio' })
  @MaxLength(36, { message: 'El ID del cliente no puede exceder los 36 caracteres' })
  idCliente: string;

  @IsString()
  @IsNotEmpty({ message: 'La fecha de facturación es obligatoria' })
  fechaFacturacion: string;

  @IsOptional()
  @IsString()
  @MaxLength(40, { message: 'El número de factura no puede exceder los 40 caracteres' })
  nroFactura?: string | null;

  @IsString()
  @IsNotEmpty({ message: 'La fecha desde viajes es obligatoria' })
  fechaDesdeViajes: string;

  @IsString()
  @IsNotEmpty({ message: 'La fecha hasta viajes es obligatoria' })
  fechaHastaViajes: string;

  @IsOptional()
  @IsString()
  fechaRecepcion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10, { message: 'La moneda no puede exceder los 10 caracteres' })
  moneda?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'El monto de fletes debe ser un número válido con máximo 2 decimales' },
  )
  @Min(0, { message: 'El monto de fletes no puede ser negativo' })
  montoFletes?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'El monto de recargos debe ser un número válido con máximo 2 decimales' },
  )
  @Min(0, { message: 'El monto de recargos no puede ser negativo' })
  montoRecargos?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'El monto de descuentos debe ser un número válido con máximo 2 decimales' },
  )
  @Min(0, { message: 'El monto de descuentos no puede ser negativo' })
  montoDescuentos?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'El monto total debe ser un número válido con máximo 2 decimales' },
  )
  @Min(0, { message: 'El monto total no puede ser negativo' })
  montoTotal?: number;

  @IsOptional()
  @IsEnum(ProformaEstado, {
    message: 'El estado debe ser Borrador, Aprobada, Rechazada o Facturada',
  })
  estado?: ProformaEstado;

  @IsOptional()
  @IsString()
  observaciones?: string | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateProformaDetalleDto)
  detalles?: CreateProformaDetalleDto[];
}

export class ConfirmProformaItemDto {
  @IsOptional()
  @IsString()
  @MaxLength(36)
  idOrden?: string | null;

  @IsOptional()
  nroTransporte?: number | string | null;

  @IsOptional()
  @IsString()
  liquidacion?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  montoFleteAprobado?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  flete?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  diferenciaFlete?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  montoPeaje?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  montoCaleta?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  montoOtros?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  totalRecargosAprobados?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  observacionViaje?: string | null;

  @IsOptional()
  @IsBoolean()
  seleccionado?: boolean;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateProformaRecargoDto)
  recargos?: CreateProformaRecargoDto[];
}

export class ConfirmProformaDto {
  @IsString()
  @IsNotEmpty({ message: 'El número de proforma es obligatorio' })
  @MaxLength(50, { message: 'El número de proforma no puede exceder los 50 caracteres' })
  nroProforma: string;

  @IsString()
  @IsNotEmpty({ message: 'El cliente es obligatorio' })
  @MaxLength(36, { message: 'El ID del cliente no puede exceder los 36 caracteres' })
  idCliente: string;

  @IsString()
  @IsNotEmpty({ message: 'La fecha de facturación es obligatoria' })
  fechaFacturacion: string;

  @IsOptional()
  @IsString()
  @MaxLength(40, { message: 'El número de factura no puede exceder los 40 caracteres' })
  nroFactura?: string | null;

  @IsString()
  @IsNotEmpty({ message: 'La fecha desde viajes es obligatoria' })
  fechaDesdeViajes: string;

  @IsString()
  @IsNotEmpty({ message: 'La fecha hasta viajes es obligatoria' })
  fechaHastaViajes: string;

  @IsOptional()
  @IsString()
  fechaRecepcion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  moneda?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  montoDescuentos?: number;

  @IsOptional()
  @IsEnum(ProformaEstado)
  estado?: ProformaEstado;

  @IsOptional()
  @IsString()
  observaciones?: string | null;

  @IsOptional()
  @IsBoolean()
  sincronizarGuias?: boolean;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ConfirmProformaItemDto)
  detalles?: ConfirmProformaItemDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ConfirmProformaItemDto)
  items?: ConfirmProformaItemDto[];
}
