import { IsString, IsOptional, IsEmail, IsNotEmpty, MaxLength, IsNumber, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';

export class CreateClienteDto {
    @IsString()
    @IsNotEmpty({ message: 'La razón social es obligatoria' })
    @MaxLength(150, { message: 'La razón social no puede exceder los 150 caracteres' })
    razonSocial: string;

    @IsString()
    @IsOptional()
    @MaxLength(150, { message: 'El nombre comercial no puede exceder los 150 caracteres' })
    nombreComercial?: string;

    @IsString()
    @IsNotEmpty({ message: 'El RIF es obligatorio' })
    @MaxLength(30, { message: 'El RIF no puede exceder los 30 caracteres' })
    rif: string;

    @IsString()
    @IsNotEmpty({ message: 'La dirección fiscal es obligatoria' })
    @MaxLength(255, { message: 'La dirección fiscal no puede exceder los 255 caracteres' })
    direccionFiscal: string;

    @IsString()
    @IsNotEmpty({ message: 'El teléfono de contacto es obligatorio' })
    @MaxLength(30, { message: 'El teléfono no puede exceder los 30 caracteres' })
    telefonoContacto: string;

    @IsString()
    @IsNotEmpty({ message: 'La persona de contacto es obligatoria' })
    @MaxLength(255, { message: 'La persona de contacto no puede exceder los 255 caracteres' })
    personaContacto: string;

    @IsEmail({}, { message: 'El formato del correo electrónico de facturación no es válido' })
    @IsNotEmpty({ message: 'El email de facturación es obligatorio' })
    @MaxLength(100, { message: 'El email no puede exceder los 100 caracteres' })
    emailFacturacion: string;

    @IsOptional()
    @Type(() => Number)
    @IsNumber({ maxDecimalPlaces: 2 }, { message: 'El porcentaje TAB debe ser un número válido con máximo 2 decimales' })
    @Min(0, { message: 'El porcentaje TAB no puede ser negativo' })
    @Max(100, { message: 'El porcentaje TAB no puede exceder el 100%' })
    porcentajeTab?: number;

    @IsOptional()
    @Type(() => Number)
    @IsNumber({ maxDecimalPlaces: 2 }, { message: 'El porcentaje 241 debe ser un número válido con máximo 2 decimales' })
    @Min(0, { message: 'El porcentaje 241 no puede ser negativo' })
    @Max(100, { message: 'El porcentaje 241 no puede exceder el 100%' })
    porcentaje241?: number;
}