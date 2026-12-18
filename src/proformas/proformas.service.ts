import {
  Injectable,
  HttpException,
  HttpStatus,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, ProformaEstado, RecargoAprobacion } from '@prisma/client';
import { randomUUID } from 'crypto';
import FormData from 'form-data';
import axios from 'axios';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  ConfirmProformaDto,
  ConfirmProformaItemDto,
  CreateProformaDetalleDto,
  CreateProformaDto,
  CreateProformaRecargoDto,
} from './dto/create-proforma.dto.js';
import {
  UpdateProformaDetalleDto,
  UpdateProformaDto,
  UpdateProformaEstadoDto,
} from './dto/update-proforma.dto.js';

export interface ExtractedProformaItem {
  pagina?: number;
  rif_transportista?: string;
  liquidacion?: string;
  pto_planif?: string;
  centro?: string;
  destinatario?: string;
  placa?: string;
  conductor?: string;
  flete?: number | null;
  monto_peaje?: number | null;
  monto_caleta?: number | null;
  monto_otros?: number | null;
  total_sin_iva?: number | null;
}

export interface ExtractedSummaryTotals {
  flete_total?: number | null;
  peaje_total?: number | null;
  caleta_total?: number | null;
  otros_total?: number | null;
  total_sin_iva?: number | null;
}

export interface FiltrosProformas {
  idCliente?: string;
  estado?: string;
  fechaInicio?: string;
  fechaFin?: string;
  nroProforma?: string;
  nroFactura?: string;
}

const MAX_INT_32 = 2147483647;

@Injectable()
export class ProformasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private round2(value: number): number {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  private toNumber(value: unknown, fallback = 0): number {
    if (value === null || value === undefined || value === '') return fallback;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  private normalizeUpper(value?: string | null): string {
    return (value || '').trim().toUpperCase();
  }

  private normalizeDigits(value?: string | null): string {
    return (value || '').replace(/\D+/g, '');
  }

  private stripLeadingZeros(value: string): string {
    return value.replace(/^0+(?=\d)/, '');
  }

  private normalizePlaca(value?: string | null): string {
    return (value || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  }

  private normalizeText(value?: string | null): string {
    return (value || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private normalizeRif(value?: string | null): string {
    return (value || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  }

  private parseFecha(raw: string | Date | null | undefined, campo: string): Date {
    if (!raw) {
      throw new BadRequestException(`La fecha (${campo}) es obligatoria.`);
    }
    if (raw instanceof Date) {
      if (Number.isNaN(raw.getTime())) {
        throw new BadRequestException(`La fecha proporcionada en ${campo} no es válida.`);
      }
      return raw;
    }

    const texto = String(raw).trim();
    if (!texto) {
      throw new BadRequestException(`La fecha (${campo}) es obligatoria.`);
    }

    // Formato YYYY-MM-DD (o con separador / o .)
    const matchYMD = texto.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (matchYMD) {
      const year = parseInt(matchYMD[1], 10);
      const month = parseInt(matchYMD[2], 10) - 1;
      const day = parseInt(matchYMD[3], 10);
      const date = new Date(Date.UTC(year, month, day));
      if (!Number.isNaN(date.getTime())) return date;
    }

    // Formato DD/MM/YYYY (o DD-MM-YYYY / DD.MM.YYYY)
    const matchDMY = texto.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (matchDMY) {
      const day = parseInt(matchDMY[1], 10);
      const month = parseInt(matchDMY[2], 10) - 1;
      let year = parseInt(matchDMY[3], 10);
      if (year < 100) year += 2000;
      const date = new Date(Date.UTC(year, month, day));
      if (!Number.isNaN(date.getTime())) return date;
    }

    const parsed = new Date(texto);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`La fecha proporcionada en ${campo} no es válida.`);
    }
    return parsed;
  }

  private parseNroTransporteInt(raw: unknown, fallback?: unknown): number {
    const candidates = [raw, fallback];
    for (const candidate of candidates) {
      if (candidate === null || candidate === undefined) continue;
      if (typeof candidate === 'number' && Number.isInteger(candidate)) {
        if (candidate >= 0 && candidate <= MAX_INT_32) return candidate;
      }
      if (typeof candidate !== 'string' && typeof candidate !== 'number') continue;
      const digits = this.normalizeDigits(String(candidate));
      if (digits) {
        const parsed = parseInt(digits, 10);
        if (Number.isSafeInteger(parsed) && parsed <= MAX_INT_32) {
          return parsed;
        }
        // Si excede INT(11), conservar los últimos 9 dígitos para no fallar por overflow
        const truncated = parseInt(digits.slice(-9), 10);
        if (Number.isSafeInteger(truncated) && truncated <= MAX_INT_32) {
          return truncated;
        }
      }
    }
    return 0;
  }

  private manejarErrorPrisma(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        throw new ConflictException(
          'Conflicto de unicidad: una de las órdenes de viaje ya se encuentra asociada a otra proforma.',
        );
      }
      if (error.code === 'P2025') {
        throw new NotFoundException('El registro de proforma solicitado no existe.');
      }
      if (error.code === 'P2003') {
        throw new BadRequestException(
          'Referencia inválida: verifique que el cliente, orden de viaje o recargo existan.',
        );
      }
    }
    throw error;
  }

  private readonly proformaInclude = {
    cliente: {
      select: {
        idCliente: true,
        razonSocial: true,
        nombreComercial: true,
        rif: true,
        emailFacturacion: true,
      },
    },
    detalles: {
      orderBy: { nroTransporte: 'asc' as const },
      include: {
        orden: {
          select: {
            idOrden: true,
            nroTransporte: true,
            fechaProgramadaCarga: true,
            fechaEntregaEstimada: true,
            montoFleteCliente: true,
            moneda: true,
            estadoOrden: true,
            estadoFacturacion: true,
            fechaFacturacion: true,
            nroFactura: true,
            ruta: {
              select: {
                idRuta: true,
                nombreRuta: true,
                ciudadOrigen: true,
                ciudadDestino: true,
              },
            },
            puntoOrigen: {
              select: {
                idPunto: true,
                codigoPuntoc: true,
                nombreSede: true,
              },
            },
            puntoDestino: {
              select: {
                idPunto: true,
                codigoPuntoc: true,
                nombreSede: true,
              },
            },
            vehiculoMotriz: {
              select: {
                idVehiculo: true,
                placa: true,
                marca: true,
                modelo: true,
              },
            },
            conductor: {
              select: {
                idConductor: true,
                nombres: true,
                apellidos: true,
                cedulaIdentidad: true,
              },
            },
            guiasViajesRecargos: {
              include: {
                recargo: {
                  select: {
                    idRecargo: true,
                    concepto: true,
                    moneda: true,
                  },
                },
              },
            },
          },
        },
        recargos: {
          include: {
            recargo: {
              select: {
                idRecargo: true,
                concepto: true,
                tipoCalculo: true,
                valor: true,
                moneda: true,
              },
            },
            guiasRecargos: {
              select: {
                idViajeRecargo: true,
                monto: true,
                estado: true,
              },
            },
          },
        },
      },
    },
    _count: {
      select: {
        detalles: true,
      },
    },
  };

  /**
   * Procesa el PDF de proforma mediante el microservicio extractor en Python (/extract-proforma)
   * y concilia cada registro contra guias_viajes y proforma_detalles para detectar coincidencias y colisiones.
   */
  async getProformaPreview(file: any) {
    if (!file) {
      throw new HttpException('No se ha adjuntado ningún archivo PDF.', HttpStatus.BAD_REQUEST);
    }

    const formData = new FormData();
    formData.append('file', file.buffer, {
      filename: file.originalname,
      contentType: file.mimetype || 'application/pdf',
    });

    const extractorUrl =
      this.config.get<string>('PROFORMA_EXTRACTOR_URL') ??
      this.config.get<string>('EXTRACTOR_URL') ??
      'http://127.0.0.1:8000';

    let rawItems: ExtractedProformaItem[] = [];
    let summaryTotalsPdf: ExtractedSummaryTotals = {
      flete_total: null,
      peaje_total: null,
      caleta_total: null,
      otros_total: null,
      total_sin_iva: null,
    };

    try {
      const pythonResponse = await axios.post(`${extractorUrl}/extract-proforma`, formData, {
        headers: { ...formData.getHeaders() },
        timeout: 30000,
      });

      rawItems = Array.isArray(pythonResponse.data?.items) ? pythonResponse.data.items : [];
      if (pythonResponse.data?.totales_resumen) {
        summaryTotalsPdf = pythonResponse.data.totales_resumen;
      }
    } catch (error: unknown) {
      const err = error as any;
      const errorMsg = err.response?.data?.detail || err.message;
      throw new HttpException(
        `Error al procesar el PDF de proforma en el extractor: ${errorMsg}. Verifique que el servicio extractor esté en ejecución en ${extractorUrl}.`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    if (rawItems.length === 0) {
      return {
        nombreArchivo: file.originalname,
        totalRegistros: 0,
        coincidentes: 0,
        colisiones: 0,
        sinOrden: 0,
        nuevos: 0,
        todosExisten: false,
        clienteDetectado: null,
        fechasSugeridas: null,
        totalesResumen: {
          pdf: summaryTotalsPdf,
          calculado: {
            montoFletes: 0,
            montoPeaje: 0,
            montoCaleta: 0,
            montoOtros: 0,
            montoRecargos: 0,
            montoTotal: 0,
            diferenciaFletes: 0,
          },
        },
        items: [],
        clientesDisponibles: [],
        guiasDisponibles: [],
      };
    }

    // 1. Cargar catálogos y guías de viaje desde BD para conciliación
    const [guiasBd, clientesBd, puntosBd] = await Promise.all([
      this.prisma.guiaViaje.findMany({
        orderBy: { fechaProgramadaCarga: 'desc' },
        select: {
          idOrden: true,
          nroTransporte: true,
          idCliente: true,
          fechaProgramadaCarga: true,
          fechaEntregaEstimada: true,
          moneda: true,
          montoFleteCliente: true,
          estadoOrden: true,
          estadoFacturacion: true,
          fechaFacturacion: true,
          nroFactura: true,
          cliente: {
            select: {
              idCliente: true,
              razonSocial: true,
              nombreComercial: true,
              rif: true,
            },
          },
          ruta: {
            select: {
              idRuta: true,
              nombreRuta: true,
            },
          },
          puntoOrigen: {
            select: {
              idPunto: true,
              codigoPuntoc: true,
              nombreSede: true,
            },
          },
          puntoDestino: {
            select: {
              idPunto: true,
              codigoPuntoc: true,
              nombreSede: true,
            },
          },
          vehiculoMotriz: {
            select: {
              idVehiculo: true,
              placa: true,
            },
          },
          conductor: {
            select: {
              idConductor: true,
              nombres: true,
              apellidos: true,
            },
          },
          proformaDetalles: {
            select: {
              idDetalle: true,
              idProforma: true,
              montoFleteAprobado: true,
              totalRecargosAprobados: true,
              proforma: {
                select: {
                  nroProforma: true,
                  estado: true,
                  nroFactura: true,
                },
              },
            },
          },
          guiasViajesRecargos: {
            select: {
              idViajeRecargo: true,
              idRecargo: true,
              monto: true,
              estado: true,
              idProformaRecargo: true,
              observaciones: true,
              recargo: {
                select: {
                  idRecargo: true,
                  concepto: true,
                  moneda: true,
                },
              },
            },
          },
        },
      }),
      this.prisma.cliente.findMany({
        orderBy: { fechaCreacion: 'asc' },
        select: {
          idCliente: true,
          razonSocial: true,
          nombreComercial: true,
          rif: true,
          emailFacturacion: true,
        },
      }),
      this.prisma.puntoCargaDescarga.findMany({
        where: { activo: true },
        select: {
          idPunto: true,
          codigoPuntoc: true,
          nombreSede: true,
          idCliente: true,
          cliente: {
            select: {
              idCliente: true,
              razonSocial: true,
              nombreComercial: true,
              rif: true,
            },
          },
        },
      }),
    ]);

    // 2. Construir índices rápidos para emparejamiento de guias_viajes
    type GuiaBd = (typeof guiasBd)[number];
    const guiasPorNroExacto = new Map<string, GuiaBd>();
    const guiasPorNroDigitos = new Map<string, GuiaBd>();
    const guiasPorPlaca = new Map<string, GuiaBd[]>();

    for (const g of guiasBd) {
      if (g.nroTransporte) {
        const keyExacto = this.normalizeUpper(g.nroTransporte);
        guiasPorNroExacto.set(keyExacto, g);

        const digitos = this.stripLeadingZeros(this.normalizeDigits(g.nroTransporte));
        if (digitos && !guiasPorNroDigitos.has(digitos)) {
          guiasPorNroDigitos.set(digitos, g);
        }
      }

      const placaNorm = this.normalizePlaca(g.vehiculoMotriz?.placa);
      if (placaNorm) {
        const lista = guiasPorPlaca.get(placaNorm) || [];
        lista.push(g);
        guiasPorPlaca.set(placaNorm, lista);
      }
    }

    const puntosPorCodigo = new Map<string, (typeof puntosBd)[number]>();
    for (const p of puntosBd) {
      if (p.codigoPuntoc) {
        puntosPorCodigo.set(this.normalizeUpper(p.codigoPuntoc), p);
      }
    }

    const ordenesAsignadasEnPreview = new Set<string>();

    // 3. Conciliar cada fila extraída del PDF
    const formattedItems = rawItems.map((item, index) => {
      const liquidacion = (item.liquidacion || '').trim();
      const liqExacto = this.normalizeUpper(liquidacion);
      const liqDigitos = this.stripLeadingZeros(this.normalizeDigits(liquidacion));

      let guiaMatch: GuiaBd | null = null;
      let matchTipo: 'nro_transporte' | 'vehiculo_conductor' | 'sin_coincidencia' = 'sin_coincidencia';

      if (liqExacto && guiasPorNroExacto.has(liqExacto)) {
        guiaMatch = guiasPorNroExacto.get(liqExacto)!;
        matchTipo = 'nro_transporte';
      } else if (liqDigitos && guiasPorNroDigitos.has(liqDigitos)) {
        guiaMatch = guiasPorNroDigitos.get(liqDigitos)!;
        matchTipo = 'nro_transporte';
      } else {
        // Fallback prudente: buscar coincidencia única por placa + conductor/destino en guías aún no proformadas
        const placaNorm = this.normalizePlaca(item.placa);
        const conductorNorm = this.normalizeText(item.conductor);
        const destinatarioNorm = this.normalizeText(item.destinatario);

        if (placaNorm && guiasPorPlaca.has(placaNorm)) {
          const candidatas = (guiasPorPlaca.get(placaNorm) || []).filter((g) => {
            if (g.proformaDetalles.length > 0) return false;
            if (ordenesAsignadasEnPreview.has(g.idOrden)) return false;

            const condGuia = g.conductor
              ? this.normalizeText(`${g.conductor.nombres} ${g.conductor.apellidos}`)
              : '';
            const destGuia = this.normalizeText(g.puntoDestino?.nombreSede);

            const coincideConductor =
              conductorNorm &&
              condGuia &&
              (condGuia.includes(conductorNorm) ||
                conductorNorm.includes(condGuia) ||
                conductorNorm.split(' ').filter((w) => w.length > 2).every((w) => condGuia.includes(w)));

            const coincideDestino =
              destinatarioNorm &&
              destGuia &&
              (destGuia.includes(destinatarioNorm) || destinatarioNorm.includes(destGuia));

            return Boolean(coincideConductor || coincideDestino);
          });

          if (candidatas.length === 1) {
            guiaMatch = candidatas[0];
            matchTipo = 'vehiculo_conductor';
          }
        }
      }

      if (guiaMatch) {
        ordenesAsignadasEnPreview.add(guiaMatch.idOrden);
      }

      const detalleExistente = guiaMatch?.proformaDetalles?.[0] || null;
      const yaEnProforma = Boolean(detalleExistente);
      const sinOrden = !guiaMatch;

      const montoFleteAprobado = this.round2(this.toNumber(item.flete, 0));
      const montoPeaje = this.round2(this.toNumber(item.monto_peaje, 0));
      const montoCaleta = this.round2(this.toNumber(item.monto_caleta, 0));
      const montoOtros = this.round2(this.toNumber(item.monto_otros, 0));
      const totalRecargosAprobados = this.round2(montoPeaje + montoCaleta + montoOtros);
      const totalSinIva =
        item.total_sin_iva !== null && item.total_sin_iva !== undefined
          ? this.round2(this.toNumber(item.total_sin_iva, 0))
          : this.round2(montoFleteAprobado + totalRecargosAprobados);

      const montoFleteSistema = guiaMatch ? this.round2(this.toNumber(guiaMatch.montoFleteCliente, 0)) : 0;
      const diferenciaFlete = guiaMatch ? this.round2(montoFleteAprobado - montoFleteSistema) : 0;

      const nroTransporteNum = this.parseNroTransporteInt(guiaMatch?.nroTransporte, liquidacion || index + 1);

      return {
        id: `prof-item-${randomUUID()}`,
        pagina: item.pagina ?? 1,
        rifTransportista: (item.rif_transportista || '').trim(),
        liquidacion,
        ptoPlanif: (item.pto_planif || '').trim(),
        centro: (item.centro || '').trim(),
        destinatario: (item.destinatario || '').trim(),
        placa: (item.placa || '').trim(),
        conductor: (item.conductor || '').trim(),
        idOrden: guiaMatch?.idOrden || null,
        nroTransporte: nroTransporteNum,
        nroTransporteTexto: guiaMatch?.nroTransporte || liquidacion || null,
        matchTipo,
        sinOrden,
        yaEnProforma,
        colision: yaEnProforma,
        seleccionado: !sinOrden && !yaEnProforma,
        montoFleteSistema,
        montoFleteAprobado,
        diferenciaFlete,
        montoPeaje,
        montoCaleta,
        montoOtros,
        totalRecargosAprobados,
        totalSinIva,
        observacionViaje: '',
        colisionDetalle: detalleExistente
          ? {
              idDetalle: detalleExistente.idDetalle,
              idProforma: detalleExistente.idProforma,
              nroProforma: detalleExistente.proforma.nroProforma,
              estadoProforma: detalleExistente.proforma.estado,
              nroFactura: detalleExistente.proforma.nroFactura,
            }
          : null,
        guiaMatch: guiaMatch
          ? {
              idOrden: guiaMatch.idOrden,
              nroTransporte: guiaMatch.nroTransporte,
              fechaProgramadaCarga: guiaMatch.fechaProgramadaCarga,
              fechaEntregaEstimada: guiaMatch.fechaEntregaEstimada,
              montoFleteCliente: this.toNumber(guiaMatch.montoFleteCliente, 0),
              moneda: guiaMatch.moneda,
              estadoOrden: guiaMatch.estadoOrden,
              estadoFacturacion: guiaMatch.estadoFacturacion,
              nroFactura: guiaMatch.nroFactura,
              ruta: guiaMatch.ruta?.nombreRuta || null,
              origen: guiaMatch.puntoOrigen
                ? `[${guiaMatch.puntoOrigen.codigoPuntoc}] ${guiaMatch.puntoOrigen.nombreSede}`
                : null,
              destino: guiaMatch.puntoDestino
                ? `[${guiaMatch.puntoDestino.codigoPuntoc}] ${guiaMatch.puntoDestino.nombreSede}`
                : null,
              placa: guiaMatch.vehiculoMotriz?.placa || null,
              conductor: guiaMatch.conductor
                ? `${guiaMatch.conductor.nombres} ${guiaMatch.conductor.apellidos}`
                : null,
              cliente: guiaMatch.cliente,
              recargosRegistrados: guiaMatch.guiasViajesRecargos.map((r) => ({
                idViajeRecargo: r.idViajeRecargo,
                idRecargo: r.idRecargo,
                concepto: r.recargo?.concepto || 'Recargo',
                moneda: r.recargo?.moneda || guiaMatch.moneda,
                monto: this.toNumber(r.monto, 0),
                estado: r.estado,
                idProformaRecargo: r.idProformaRecargo,
                observaciones: r.observaciones,
              })),
            }
          : null,
      };
    });

    // 4. Detectar cliente sugerido a partir de las guías emparejadas, puntos o RIF
    let clienteDetectado: {
      idCliente: string;
      razonSocial: string;
      nombreComercial: string;
      rif: string;
    } | null = null;

    for (const item of formattedItems) {
      if (item.guiaMatch?.cliente) {
        clienteDetectado = {
          idCliente: item.guiaMatch.cliente.idCliente,
          razonSocial: item.guiaMatch.cliente.razonSocial,
          nombreComercial: item.guiaMatch.cliente.nombreComercial || item.guiaMatch.cliente.razonSocial,
          rif: item.guiaMatch.cliente.rif,
        };
        break;
      }
    }

    if (!clienteDetectado) {
      for (const item of formattedItems) {
        const codigo = this.normalizeUpper(item.ptoPlanif || item.centro);
        const punto = codigo ? puntosPorCodigo.get(codigo) : null;
        if (punto?.cliente) {
          clienteDetectado = {
            idCliente: punto.cliente.idCliente,
            razonSocial: punto.cliente.razonSocial,
            nombreComercial: punto.cliente.nombreComercial || punto.cliente.razonSocial,
            rif: punto.cliente.rif,
          };
          break;
        }
      }
    }

    if (!clienteDetectado) {
      for (const item of formattedItems) {
        const rifNorm = this.normalizeRif(item.rifTransportista);
        if (!rifNorm) continue;
        const cli = clientesBd.find((c) => this.normalizeRif(c.rif) === rifNorm);
        if (cli) {
          clienteDetectado = {
            idCliente: cli.idCliente,
            razonSocial: cli.razonSocial,
            nombreComercial: cli.nombreComercial || cli.razonSocial,
            rif: cli.rif,
          };
          break;
        }
      }
    }

    // 5. Sugerir rango de fechas desde las guías emparejadas
    const fechasViajes = formattedItems
      .map((i) => i.guiaMatch?.fechaProgramadaCarga)
      .filter((d): d is Date => Boolean(d))
      .map((d) => new Date(d).getTime())
      .filter((t) => !Number.isNaN(t));

    const fechasSugeridas =
      fechasViajes.length > 0
        ? {
            fechaDesdeViajes: new Date(Math.min(...fechasViajes)).toISOString().slice(0, 10),
            fechaHastaViajes: new Date(Math.max(...fechasViajes)).toISOString().slice(0, 10),
          }
        : null;

    // 6. Totales calculados y contadores
    const montoFletesCalc = this.round2(formattedItems.reduce((acc, i) => acc + i.montoFleteAprobado, 0));
    const montoPeajeCalc = this.round2(formattedItems.reduce((acc, i) => acc + i.montoPeaje, 0));
    const montoCaletaCalc = this.round2(formattedItems.reduce((acc, i) => acc + i.montoCaleta, 0));
    const montoOtrosCalc = this.round2(formattedItems.reduce((acc, i) => acc + i.montoOtros, 0));
    const montoRecargosCalc = this.round2(
      formattedItems.reduce((acc, i) => acc + i.totalRecargosAprobados, 0),
    );
    const montoTotalCalc = this.round2(formattedItems.reduce((acc, i) => acc + i.totalSinIva, 0));
    const diferenciaFletesCalc = this.round2(formattedItems.reduce((acc, i) => acc + i.diferenciaFlete, 0));

    const coincidentesCount = formattedItems.filter((i) => !i.sinOrden).length;
    const colisionesCount = formattedItems.filter((i) => i.yaEnProforma).length;
    const sinOrdenCount = formattedItems.filter((i) => i.sinOrden).length;
    const nuevosCount = formattedItems.filter((i) => !i.sinOrden && !i.yaEnProforma).length;

    // 7. Guías disponibles sin proforma para asociación manual desde la UI
    const guiasDisponibles = guiasBd
      .filter((g) => g.proformaDetalles.length === 0)
      .slice(0, 200)
      .map((g) => ({
        idOrden: g.idOrden,
        nroTransporte: g.nroTransporte,
        idCliente: g.idCliente,
        fechaProgramadaCarga: g.fechaProgramadaCarga,
        montoFleteCliente: this.toNumber(g.montoFleteCliente, 0),
        moneda: g.moneda,
        estadoOrden: g.estadoOrden,
        placa: g.vehiculoMotriz?.placa || null,
        conductor: g.conductor ? `${g.conductor.nombres} ${g.conductor.apellidos}` : null,
        ruta: g.ruta?.nombreRuta || null,
        destino: g.puntoDestino?.nombreSede || null,
      }));

    return {
      nombreArchivo: file.originalname,
      totalRegistros: formattedItems.length,
      coincidentes: coincidentesCount,
      colisiones: colisionesCount,
      sinOrden: sinOrdenCount,
      nuevos: nuevosCount,
      todosExisten: formattedItems.length > 0 && colisionesCount === formattedItems.length,
      clienteDetectado,
      fechasSugeridas,
      totalesResumen: {
        pdf: summaryTotalsPdf,
        calculado: {
          montoFletes: montoFletesCalc,
          montoPeaje: montoPeajeCalc,
          montoCaleta: montoCaletaCalc,
          montoOtros: montoOtrosCalc,
          montoRecargos: montoRecargosCalc,
          montoTotal: montoTotalCalc,
          diferenciaFletes: diferenciaFletesCalc,
        },
      },
      items: formattedItems,
      clientesDisponibles: clientesBd,
      guiasDisponibles,
    };
  }

  /**
   * Confirma y guarda en BD (proformas, proforma_detalles, proforma_recargos)
   * una proforma proveniente del flujo de vista previa del PDF, omitiendo colisiones
   * y registros sin orden de viaje asociada (mismo tratamiento que saveConfirmedSchedule).
   */
  async saveConfirmedProforma(dto: ConfirmProformaDto) {
    const cliente = await this.prisma.cliente.findUnique({
      where: { idCliente: dto.idCliente },
      select: { idCliente: true, razonSocial: true },
    });
    if (!cliente) {
      throw new NotFoundException(`Cliente con ID ${dto.idCliente} no fue encontrado.`);
    }

    const fechaFacturacion = this.parseFecha(dto.fechaFacturacion, 'fechaFacturacion');
    const fechaDesdeViajes = this.parseFecha(dto.fechaDesdeViajes, 'fechaDesdeViajes');
    const fechaHastaViajes = this.parseFecha(dto.fechaHastaViajes, 'fechaHastaViajes');

    if (fechaDesdeViajes > fechaHastaViajes) {
      throw new BadRequestException(
        'La fecha desde viajes no puede ser posterior a la fecha hasta viajes.',
      );
    }

    const fechaRecepcion = dto.fechaRecepcion
      ? this.parseFecha(dto.fechaRecepcion, 'fechaRecepcion')
      : new Date();

    const rawList: ConfirmProformaItemDto[] = (dto.detalles ?? dto.items ?? []).filter(
      (item) => item.seleccionado !== false,
    );

    if (rawList.length === 0) {
      throw new BadRequestException('No se enviaron viajes/detalles seleccionados para confirmar la proforma.');
    }

    const idsOrdenesEnviados = Array.from(
      new Set(
        rawList
          .map((item) => (item.idOrden || '').trim())
          .filter((id) => Boolean(id)),
      ),
    );

    const [guiasExistentes, detallesExistentes] = await Promise.all([
      idsOrdenesEnviados.length > 0
        ? this.prisma.guiaViaje.findMany({
            where: { idOrden: { in: idsOrdenesEnviados } },
            select: {
              idOrden: true,
              nroTransporte: true,
              montoFleteCliente: true,
            },
          })
        : Promise.resolve([]),
      idsOrdenesEnviados.length > 0
        ? this.prisma.proformaDetalle.findMany({
            where: { idOrden: { in: idsOrdenesEnviados } },
            select: {
              idOrden: true,
              proforma: { select: { nroProforma: true } },
            },
          })
        : Promise.resolve([]),
    ]);

    const guiasMap = new Map(guiasExistentes.map((g) => [g.idOrden, g]));
    const colisionMap = new Map(detallesExistentes.map((d) => [d.idOrden, d.proforma.nroProforma]));
    const procesadosEnLote = new Set<string>();

    const detallesValidos: Array<{
      idOrden: string;
      nroTransporte: number;
      montoFleteAprobado: number;
      diferenciaFlete: number;
      totalRecargosAprobados: number;
      observacionViaje: string | null;
      recargos: CreateProformaRecargoDto[];
    }> = [];

    const omitidosPorColision: Array<{ idOrden: string; nroTransporte: string; nroProformaExistente: string }> =
      [];
    const omitidosSinOrden: Array<{ liquidacion: string }> = [];

    for (const item of rawList) {
      const idOrden = (item.idOrden || '').trim();
      const refTxt = String(item.nroTransporte ?? item.liquidacion ?? 'S/N').trim();

      if (!idOrden || !guiasMap.has(idOrden)) {
        omitidosSinOrden.push({ liquidacion: refTxt });
        continue;
      }

      if (colisionMap.has(idOrden) || procesadosEnLote.has(idOrden)) {
        omitidosPorColision.push({
          idOrden,
          nroTransporte: guiasMap.get(idOrden)?.nroTransporte || refTxt,
          nroProformaExistente: colisionMap.get(idOrden) || dto.nroProforma,
        });
        continue;
      }

      procesadosEnLote.add(idOrden);
      const guia = guiasMap.get(idOrden)!;

      const montoFleteAprobado = this.round2(
        this.toNumber(item.montoFleteAprobado ?? item.flete, 0),
      );
      const montoFleteSistema = this.toNumber(guia.montoFleteCliente, 0);
      const diferenciaFlete =
        item.diferenciaFlete !== undefined && item.diferenciaFlete !== null
          ? this.round2(this.toNumber(item.diferenciaFlete, 0))
          : this.round2(montoFleteAprobado - montoFleteSistema);

      const recargosNormalizados = Array.isArray(item.recargos) ? item.recargos : [];
      const sumaRecargosExplicitos = this.round2(
        recargosNormalizados.reduce((acc, r) => acc + this.toNumber(r.montoTotalAprobado, 0), 0),
      );
      const sumaRecargosPdf = this.round2(
        this.toNumber(item.montoPeaje, 0) +
          this.toNumber(item.montoCaleta, 0) +
          this.toNumber(item.montoOtros, 0),
      );

      const totalRecargosAprobados =
        item.totalRecargosAprobados !== undefined && item.totalRecargosAprobados !== null
          ? this.round2(this.toNumber(item.totalRecargosAprobados, 0))
          : recargosNormalizados.length > 0
            ? sumaRecargosExplicitos
            : sumaRecargosPdf;

      const nroTransporteInt = this.parseNroTransporteInt(
        item.nroTransporte,
        guia.nroTransporte ?? item.liquidacion,
      );

      detallesValidos.push({
        idOrden,
        nroTransporte: nroTransporteInt,
        montoFleteAprobado,
        diferenciaFlete,
        totalRecargosAprobados,
        observacionViaje: item.observacionViaje ? String(item.observacionViaje).trim().slice(0, 255) : null,
        recargos: recargosNormalizados,
      });
    }

    if (detallesValidos.length === 0) {
      return {
        success: false,
        message:
          'No se pudo registrar la proforma: todos los viajes enviados ya pertenecen a otra proforma o no tienen una orden de viaje válida asociada.',
        guardados: 0,
        omitidosPorColision: omitidosPorColision.length,
        omitidosSinOrden: omitidosSinOrden.length,
        detallesOmitidos: {
          colisiones: omitidosPorColision,
          sinOrden: omitidosSinOrden,
        },
      };
    }

    const montoFletes = this.round2(
      detallesValidos.reduce((acc, d) => acc + d.montoFleteAprobado, 0),
    );
    const montoRecargos = this.round2(
      detallesValidos.reduce((acc, d) => acc + d.totalRecargosAprobados, 0),
    );
    const montoDescuentos = this.round2(this.toNumber(dto.montoDescuentos, 0));
    const montoTotal = this.round2(Math.max(0, montoFletes + montoRecargos - montoDescuentos));
    const estadoFinal = dto.estado ?? ProformaEstado.Borrador;
    const nroFacturaLimpio = dto.nroFactura ? dto.nroFactura.trim() : null;

    if (estadoFinal === ProformaEstado.Facturada && !nroFacturaLimpio) {
      throw new BadRequestException(
        'Para registrar una proforma en estado Facturada debe indicar el número de factura (nroFactura).',
      );
    }

    try {
      const proformaCreada = await this.prisma.$transaction(async (tx) => {
        const proforma = await tx.proforma.create({
          data: {
            nroProforma: dto.nroProforma.trim(),
            idCliente: dto.idCliente,
            fechaFacturacion,
            nroFactura: nroFacturaLimpio,
            fechaDesdeViajes,
            fechaHastaViajes,
            fechaRecepcion,
            moneda: (dto.moneda || 'USD').trim().toUpperCase(),
            montoFletes,
            montoRecargos,
            montoDescuentos,
            montoTotal,
            estado: estadoFinal,
            observaciones: dto.observaciones ? dto.observaciones.trim() : null,
          },
        });

        for (const det of detallesValidos) {
          const detalleCreado = await tx.proformaDetalle.create({
            data: {
              idProforma: proforma.idProforma,
              idOrden: det.idOrden,
              nroTransporte: det.nroTransporte,
              montoFleteAprobado: det.montoFleteAprobado,
              diferenciaFlete: det.diferenciaFlete,
              totalRecargosAprobados: det.totalRecargosAprobados,
              observacionViaje: det.observacionViaje,
            },
          });

          for (const rec of det.recargos) {
            const recargoCreado = await tx.proformaRecargo.create({
              data: {
                idDetalle: detalleCreado.idDetalle,
                idRecargo: rec.idRecargo || null,
                montoTotalAprobado: this.round2(this.toNumber(rec.montoTotalAprobado, 0)),
                estadoAprobacion: rec.estadoAprobacion ?? RecargoAprobacion.Aprobado,
              },
            });

            if (rec.idViajeRecargo) {
              await tx.guiaViajeRecargo.updateMany({
                where: {
                  idViajeRecargo: rec.idViajeRecargo,
                  idOrden: det.idOrden,
                },
                data: {
                  idProformaRecargo: recargoCreado.idProformaRecargo,
                  estado:
                    rec.estadoAprobacion === RecargoAprobacion.Rechazado ? 'Rechazado' : 'Procesado',
                },
              });
            }
          }
        }

        if (estadoFinal === ProformaEstado.Facturada && dto.sincronizarGuias !== false) {
          await tx.guiaViaje.updateMany({
            where: {
              idOrden: { in: detallesValidos.map((d) => d.idOrden) },
            },
            data: {
              estadoFacturacion: 'Facturado',
              fechaFacturacion,
              nroFactura: nroFacturaLimpio,
            },
          });
        }

        return await tx.proforma.findUnique({
          where: { idProforma: proforma.idProforma },
          include: this.proformaInclude,
        });
      });

      return {
        success: true,
        message: `Proforma "${dto.nroProforma.trim()}" registrada correctamente con ${detallesValidos.length} viaje(s).`,
        guardados: detallesValidos.length,
        omitidosPorColision: omitidosPorColision.length,
        omitidosSinOrden: omitidosSinOrden.length,
        detallesOmitidos: {
          colisiones: omitidosPorColision,
          sinOrden: omitidosSinOrden,
        },
        proforma: proformaCreada,
      };
    } catch (error) {
      this.manejarErrorPrisma(error);
    }
  }

  /**
   * Crea una proforma manualmente (con o sin detalles iniciales).
   */
  async create(dto: CreateProformaDto) {
    const cliente = await this.prisma.cliente.findUnique({
      where: { idCliente: dto.idCliente },
      select: { idCliente: true },
    });
    if (!cliente) {
      throw new NotFoundException(`Cliente con ID ${dto.idCliente} no fue encontrado.`);
    }

    const fechaFacturacion = this.parseFecha(dto.fechaFacturacion, 'fechaFacturacion');
    const fechaDesdeViajes = this.parseFecha(dto.fechaDesdeViajes, 'fechaDesdeViajes');
    const fechaHastaViajes = this.parseFecha(dto.fechaHastaViajes, 'fechaHastaViajes');

    if (fechaDesdeViajes > fechaHastaViajes) {
      throw new BadRequestException(
        'La fecha desde viajes no puede ser posterior a la fecha hasta viajes.',
      );
    }

    const fechaRecepcion = dto.fechaRecepcion
      ? this.parseFecha(dto.fechaRecepcion, 'fechaRecepcion')
      : new Date();

    const detalles = dto.detalles || [];
    const nroFacturaLimpio = dto.nroFactura ? dto.nroFactura.trim() : null;
    const estadoFinal = dto.estado ?? ProformaEstado.Borrador;

    if (estadoFinal === ProformaEstado.Facturada && !nroFacturaLimpio) {
      throw new BadRequestException(
        'Para crear una proforma en estado Facturada debe indicar el número de factura (nroFactura).',
      );
    }

    // Si hay detalles, validar órdenes y colisiones
    const guiasMap = new Map<string, { idOrden: string; nroTransporte: string | null; montoFleteCliente: Prisma.Decimal }>();
    if (detalles.length > 0) {
      const idsOrdenes = detalles.map((d) => d.idOrden);
      const uniqueIds = new Set(idsOrdenes);
      if (uniqueIds.size !== idsOrdenes.length) {
        throw new BadRequestException('No se puede incluir la misma orden de viaje dos veces en la proforma.');
      }

      const [guiasBd, colisiones] = await Promise.all([
        this.prisma.guiaViaje.findMany({
          where: { idOrden: { in: idsOrdenes } },
          select: { idOrden: true, nroTransporte: true, montoFleteCliente: true },
        }),
        this.prisma.proformaDetalle.findMany({
          where: { idOrden: { in: idsOrdenes } },
          select: { idOrden: true, proforma: { select: { nroProforma: true } } },
        }),
      ]);

      for (const g of guiasBd) {
        guiasMap.set(g.idOrden, g);
      }

      const faltantes = idsOrdenes.filter((id) => !guiasMap.has(id));
      if (faltantes.length > 0) {
        throw new NotFoundException(`Las siguientes órdenes de viaje no existen: ${faltantes.join(', ')}`);
      }

      if (colisiones.length > 0) {
        const info = colisiones.map((c) => `${c.idOrden} (Proforma ${c.proforma.nroProforma})`).join(', ');
        throw new ConflictException(`Las siguientes órdenes ya están asociadas a otra proforma: ${info}`);
      }
    }

    const montoDescuentos = this.round2(this.toNumber(dto.montoDescuentos, 0));
    const montoFletes =
      detalles.length > 0
        ? this.round2(detalles.reduce((acc, d) => acc + this.toNumber(d.montoFleteAprobado, 0), 0))
        : this.round2(this.toNumber(dto.montoFletes, 0));
    const montoRecargos =
      detalles.length > 0
        ? this.round2(
            detalles.reduce((acc, d) => {
              const recSum = (d.recargos || []).reduce(
                (s, r) => s + this.toNumber(r.montoTotalAprobado, 0),
                0,
              );
              return acc + this.toNumber(d.totalRecargosAprobados ?? recSum, 0);
            }, 0),
          )
        : this.round2(this.toNumber(dto.montoRecargos, 0));
    const montoTotal =
      detalles.length > 0
        ? this.round2(Math.max(0, montoFletes + montoRecargos - montoDescuentos))
        : dto.montoTotal !== undefined
          ? this.round2(this.toNumber(dto.montoTotal, 0))
          : this.round2(Math.max(0, montoFletes + montoRecargos - montoDescuentos));

    try {
      return await this.prisma.$transaction(async (tx) => {
        const proforma = await tx.proforma.create({
          data: {
            nroProforma: dto.nroProforma.trim(),
            idCliente: dto.idCliente,
            fechaFacturacion,
            nroFactura: nroFacturaLimpio,
            fechaDesdeViajes,
            fechaHastaViajes,
            fechaRecepcion,
            moneda: (dto.moneda || 'USD').trim().toUpperCase(),
            montoFletes,
            montoRecargos,
            montoDescuentos,
            montoTotal,
            estado: estadoFinal,
            observaciones: dto.observaciones ? dto.observaciones.trim() : null,
          },
        });

        for (const det of detalles) {
          const guia = guiasMap.get(det.idOrden)!;
          const montoFleteAprobado = this.round2(this.toNumber(det.montoFleteAprobado, 0));
          const diferenciaFlete =
            det.diferenciaFlete !== undefined
              ? this.round2(this.toNumber(det.diferenciaFlete, 0))
              : this.round2(montoFleteAprobado - this.toNumber(guia.montoFleteCliente, 0));
          const recargos = det.recargos || [];
          const sumaRecargos = this.round2(
            recargos.reduce((acc, r) => acc + this.toNumber(r.montoTotalAprobado, 0), 0),
          );
          const totalRecargosAprobados =
            det.totalRecargosAprobados !== undefined
              ? this.round2(this.toNumber(det.totalRecargosAprobados, 0))
              : sumaRecargos;

          const detalleCreado = await tx.proformaDetalle.create({
            data: {
              idProforma: proforma.idProforma,
              idOrden: det.idOrden,
              nroTransporte: this.parseNroTransporteInt(det.nroTransporte, guia.nroTransporte),
              montoFleteAprobado,
              diferenciaFlete,
              totalRecargosAprobados,
              observacionViaje: det.observacionViaje ? det.observacionViaje.trim() : null,
            },
          });

          for (const rec of recargos) {
            const recargoCreado = await tx.proformaRecargo.create({
              data: {
                idDetalle: detalleCreado.idDetalle,
                idRecargo: rec.idRecargo || null,
                montoTotalAprobado: this.round2(this.toNumber(rec.montoTotalAprobado, 0)),
                estadoAprobacion: rec.estadoAprobacion ?? RecargoAprobacion.Aprobado,
              },
            });

            if (rec.idViajeRecargo) {
              await tx.guiaViajeRecargo.updateMany({
                where: {
                  idViajeRecargo: rec.idViajeRecargo,
                  idOrden: det.idOrden,
                },
                data: {
                  idProformaRecargo: recargoCreado.idProformaRecargo,
                  estado:
                    rec.estadoAprobacion === RecargoAprobacion.Rechazado ? 'Rechazado' : 'Procesado',
                },
              });
            }
          }
        }

        return await tx.proforma.findUnique({
          where: { idProforma: proforma.idProforma },
          include: this.proformaInclude,
        });
      });
    } catch (error) {
      this.manejarErrorPrisma(error);
    }
  }

  /**
   * Lista todas las proformas con filtros opcionales.
   */
  async findAll(filtros: FiltrosProformas = {}) {
    const where: Prisma.ProformaWhereInput = {};

    if (filtros.idCliente) {
      where.idCliente = filtros.idCliente;
    }

    if (filtros.estado && Object.values(ProformaEstado).includes(filtros.estado as ProformaEstado)) {
      where.estado = filtros.estado as ProformaEstado;
    }

    if (filtros.nroProforma) {
      where.nroProforma = { contains: filtros.nroProforma.trim() };
    }

    if (filtros.nroFactura) {
      where.nroFactura = { contains: filtros.nroFactura.trim() };
    }

    if (filtros.fechaInicio || filtros.fechaFin) {
      where.fechaFacturacion = {};
      if (filtros.fechaInicio) {
        where.fechaFacturacion.gte = this.parseFecha(filtros.fechaInicio, 'fechaInicio');
      }
      if (filtros.fechaFin) {
        where.fechaFacturacion.lte = this.parseFecha(filtros.fechaFin, 'fechaFin');
      }
    }

    return this.prisma.proforma.findMany({
      where,
      orderBy: [{ fechaFacturacion: 'desc' }, { createdAt: 'desc' }],
      include: {
        cliente: {
          select: {
            idCliente: true,
            razonSocial: true,
            nombreComercial: true,
            rif: true,
          },
        },
        _count: {
          select: {
            detalles: true,
          },
        },
      },
    });
  }

  /**
   * Obtiene el detalle completo de una proforma por su ID.
   */
  async findOne(id: string) {
    const proforma = await this.prisma.proforma.findUnique({
      where: { idProforma: id },
      include: this.proformaInclude,
    });

    if (!proforma) {
      throw new NotFoundException(`Proforma con ID ${id} no fue encontrada.`);
    }

    return proforma;
  }

  /**
   * Actualiza los datos de cabecera de una proforma.
   */
  async update(id: string, dto: UpdateProformaDto) {
    const actual = await this.findOne(id);

    if (dto.idCliente && dto.idCliente !== actual.idCliente) {
      const cli = await this.prisma.cliente.findUnique({
        where: { idCliente: dto.idCliente },
        select: { idCliente: true },
      });
      if (!cli) {
        throw new NotFoundException(`Cliente con ID ${dto.idCliente} no fue encontrado.`);
      }
    }

    const fechaFacturacion = dto.fechaFacturacion
      ? this.parseFecha(dto.fechaFacturacion, 'fechaFacturacion')
      : actual.fechaFacturacion;
    const fechaDesdeViajes = dto.fechaDesdeViajes
      ? this.parseFecha(dto.fechaDesdeViajes, 'fechaDesdeViajes')
      : actual.fechaDesdeViajes;
    const fechaHastaViajes = dto.fechaHastaViajes
      ? this.parseFecha(dto.fechaHastaViajes, 'fechaHastaViajes')
      : actual.fechaHastaViajes;

    if (fechaDesdeViajes > fechaHastaViajes) {
      throw new BadRequestException(
        'La fecha desde viajes no puede ser posterior a la fecha hasta viajes.',
      );
    }

    const fechaRecepcion = dto.fechaRecepcion
      ? this.parseFecha(dto.fechaRecepcion, 'fechaRecepcion')
      : undefined;

    const montoFletes =
      dto.montoFletes !== undefined
        ? this.round2(this.toNumber(dto.montoFletes, 0))
        : this.toNumber(actual.montoFletes, 0);
    const montoRecargos =
      dto.montoRecargos !== undefined
        ? this.round2(this.toNumber(dto.montoRecargos, 0))
        : this.toNumber(actual.montoRecargos, 0);
    const montoDescuentos =
      dto.montoDescuentos !== undefined
        ? this.round2(this.toNumber(dto.montoDescuentos, 0))
        : this.toNumber(actual.montoDescuentos, 0);
    const montoTotal =
      dto.montoTotal !== undefined
        ? this.round2(this.toNumber(dto.montoTotal, 0))
        : this.round2(Math.max(0, montoFletes + montoRecargos - montoDescuentos));

    const estadoNuevo = dto.estado ?? actual.estado;
    const nroFacturaNuevo =
      dto.nroFactura !== undefined ? (dto.nroFactura ? dto.nroFactura.trim() : null) : actual.nroFactura;

    if (estadoNuevo === ProformaEstado.Facturada && !nroFacturaNuevo) {
      throw new BadRequestException(
        'El número de factura (nroFactura) es obligatorio cuando el estado es Facturada.',
      );
    }

    try {
      return await this.prisma.proforma.update({
        where: { idProforma: id },
        data: {
          ...(dto.nroProforma !== undefined ? { nroProforma: dto.nroProforma.trim() } : {}),
          ...(dto.idCliente !== undefined ? { idCliente: dto.idCliente } : {}),
          fechaFacturacion,
          ...(dto.nroFactura !== undefined ? { nroFactura: nroFacturaNuevo } : {}),
          fechaDesdeViajes,
          fechaHastaViajes,
          ...(fechaRecepcion !== undefined ? { fechaRecepcion } : {}),
          ...(dto.moneda !== undefined ? { moneda: dto.moneda.trim().toUpperCase() } : {}),
          montoFletes,
          montoRecargos,
          montoDescuentos,
          montoTotal,
          estado: estadoNuevo,
          ...(dto.observaciones !== undefined
            ? { observaciones: dto.observaciones ? dto.observaciones.trim() : null }
            : {}),
        },
        include: this.proformaInclude,
      });
    } catch (error) {
      this.manejarErrorPrisma(error);
    }
  }

  /**
   * Cambia el estado de la proforma (ej. Aprobada, Rechazada, Facturada) y,
   * si se marca como Facturada, permite sincronizar nro_factura y fecha_facturacion en guias_viajes.
   */
  async actualizarEstado(id: string, dto: UpdateProformaEstadoDto) {
    const actual = await this.findOne(id);

    const nroFacturaFinal =
      dto.nroFactura !== undefined ? (dto.nroFactura ? dto.nroFactura.trim() : null) : actual.nroFactura;
    const fechaFacturacionFinal = dto.fechaFacturacion
      ? this.parseFecha(dto.fechaFacturacion, 'fechaFacturacion')
      : actual.fechaFacturacion;

    if (dto.estado === ProformaEstado.Facturada && !nroFacturaFinal) {
      throw new BadRequestException(
        'El número de factura es obligatorio para marcar la proforma como Facturada.',
      );
    }

    const idsOrdenes = actual.detalles.map((d) => d.idOrden);

    return await this.prisma.$transaction(async (tx) => {
      const updated = await tx.proforma.update({
        where: { idProforma: id },
        data: {
          estado: dto.estado,
          nroFactura: nroFacturaFinal,
          fechaFacturacion: fechaFacturacionFinal,
          ...(dto.observaciones !== undefined
            ? { observaciones: dto.observaciones ? dto.observaciones.trim() : null }
            : {}),
        },
        include: this.proformaInclude,
      });

      if (dto.estado === ProformaEstado.Facturada && dto.sincronizarGuias !== false && idsOrdenes.length > 0) {
        await tx.guiaViaje.updateMany({
          where: { idOrden: { in: idsOrdenes } },
          data: {
            estadoFacturacion: 'Facturado',
            fechaFacturacion: fechaFacturacionFinal,
            nroFactura: nroFacturaFinal,
          },
        });
      }

      return updated;
    });
  }

  /**
   * Elimina una proforma (siempre que no esté Facturada).
   */
  async remove(id: string) {
    const actual = await this.findOne(id);

    if (actual.estado === ProformaEstado.Facturada) {
      throw new BadRequestException(
        'No se puede eliminar una proforma que ya se encuentra en estado Facturada.',
      );
    }

    try {
      await this.prisma.proforma.delete({
        where: { idProforma: id },
      });
    } catch (error) {
      this.manejarErrorPrisma(error);
    }
  }

  /**
   * Recalcula montoFletes, montoRecargos y montoTotal de la proforma a partir de sus detalles.
   */
  private async recalcularTotalesProforma(tx: Prisma.TransactionClient, idProforma: string) {
    const [proforma, detalles] = await Promise.all([
      tx.proforma.findUnique({
        where: { idProforma },
        select: { montoDescuentos: true },
      }),
      tx.proformaDetalle.findMany({
        where: { idProforma },
        select: {
          montoFleteAprobado: true,
          totalRecargosAprobados: true,
        },
      }),
    ]);

    if (!proforma) return;

    const montoFletes = this.round2(
      detalles.reduce((acc, d) => acc + this.toNumber(d.montoFleteAprobado, 0), 0),
    );
    const montoRecargos = this.round2(
      detalles.reduce((acc, d) => acc + this.toNumber(d.totalRecargosAprobados, 0), 0),
    );
    const montoDescuentos = this.toNumber(proforma.montoDescuentos, 0);
    const montoTotal = this.round2(Math.max(0, montoFletes + montoRecargos - montoDescuentos));

    await tx.proforma.update({
      where: { idProforma },
      data: {
        montoFletes,
        montoRecargos,
        montoTotal,
      },
    });
  }

  /**
   * Agrega un detalle (orden de viaje) a una proforma existente y recalcula sus totales.
   */
  async agregarDetalle(idProforma: string, dto: CreateProformaDetalleDto) {
    const proforma = await this.findOne(idProforma);
    if (proforma.estado === ProformaEstado.Facturada) {
      throw new BadRequestException('No se pueden agregar detalles a una proforma ya Facturada.');
    }

    const [guia, colision] = await Promise.all([
      this.prisma.guiaViaje.findUnique({
        where: { idOrden: dto.idOrden },
        select: { idOrden: true, nroTransporte: true, montoFleteCliente: true },
      }),
      this.prisma.proformaDetalle.findUnique({
        where: { idOrden: dto.idOrden },
        select: { idDetalle: true, proforma: { select: { nroProforma: true } } },
      }),
    ]);

    if (!guia) {
      throw new NotFoundException(`La orden de viaje ${dto.idOrden} no existe.`);
    }
    if (colision) {
      throw new ConflictException(
        `La orden de viaje ya está asociada a la proforma ${colision.proforma.nroProforma}.`,
      );
    }

    const montoFleteAprobado = this.round2(this.toNumber(dto.montoFleteAprobado, 0));
    const diferenciaFlete =
      dto.diferenciaFlete !== undefined
        ? this.round2(this.toNumber(dto.diferenciaFlete, 0))
        : this.round2(montoFleteAprobado - this.toNumber(guia.montoFleteCliente, 0));

    const recargos = dto.recargos || [];
    const sumaRecargos = this.round2(
      recargos.reduce((acc, r) => acc + this.toNumber(r.montoTotalAprobado, 0), 0),
    );
    const totalRecargosAprobados =
      dto.totalRecargosAprobados !== undefined
        ? this.round2(this.toNumber(dto.totalRecargosAprobados, 0))
        : sumaRecargos;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const detalle = await tx.proformaDetalle.create({
          data: {
            idProforma,
            idOrden: dto.idOrden,
            nroTransporte: this.parseNroTransporteInt(dto.nroTransporte, guia.nroTransporte),
            montoFleteAprobado,
            diferenciaFlete,
            totalRecargosAprobados,
            observacionViaje: dto.observacionViaje ? dto.observacionViaje.trim() : null,
          },
        });

        for (const rec of recargos) {
          const recargoCreado = await tx.proformaRecargo.create({
            data: {
              idDetalle: detalle.idDetalle,
              idRecargo: rec.idRecargo || null,
              montoTotalAprobado: this.round2(this.toNumber(rec.montoTotalAprobado, 0)),
              estadoAprobacion: rec.estadoAprobacion ?? RecargoAprobacion.Aprobado,
            },
          });

          if (rec.idViajeRecargo) {
            await tx.guiaViajeRecargo.updateMany({
              where: { idViajeRecargo: rec.idViajeRecargo, idOrden: dto.idOrden },
              data: {
                idProformaRecargo: recargoCreado.idProformaRecargo,
                estado:
                  rec.estadoAprobacion === RecargoAprobacion.Rechazado ? 'Rechazado' : 'Procesado',
              },
            });
          }
        }

        await this.recalcularTotalesProforma(tx, idProforma);

        return await tx.proforma.findUnique({
          where: { idProforma },
          include: this.proformaInclude,
        });
      });
    } catch (error) {
      this.manejarErrorPrisma(error);
    }
  }

  /**
   * Actualiza un detalle de proforma y recalcula los totales de la cabecera.
   */
  async actualizarDetalle(idDetalle: string, dto: UpdateProformaDetalleDto) {
    const detalleActual = await this.prisma.proformaDetalle.findUnique({
      where: { idDetalle },
      include: {
        proforma: { select: { idProforma: true, estado: true } },
        orden: { select: { montoFleteCliente: true, nroTransporte: true } },
      },
    });

    if (!detalleActual) {
      throw new NotFoundException(`Detalle de proforma con ID ${idDetalle} no fue encontrado.`);
    }

    if (detalleActual.proforma.estado === ProformaEstado.Facturada) {
      throw new BadRequestException('No se pueden modificar detalles de una proforma Facturada.');
    }

    const montoFleteAprobado =
      dto.montoFleteAprobado !== undefined
        ? this.round2(this.toNumber(dto.montoFleteAprobado, 0))
        : this.toNumber(detalleActual.montoFleteAprobado, 0);

    const diferenciaFlete =
      dto.diferenciaFlete !== undefined
        ? this.round2(this.toNumber(dto.diferenciaFlete, 0))
        : dto.montoFleteAprobado !== undefined
          ? this.round2(montoFleteAprobado - this.toNumber(detalleActual.orden.montoFleteCliente, 0))
          : this.toNumber(detalleActual.diferenciaFlete, 0);

    const sumaRecargosDto =
      dto.recargos !== undefined
        ? this.round2(
            dto.recargos.reduce((acc, r) => acc + this.toNumber(r.montoTotalAprobado, 0), 0),
          )
        : undefined;

    const totalRecargosAprobados =
      dto.totalRecargosAprobados !== undefined
        ? this.round2(this.toNumber(dto.totalRecargosAprobados, 0))
        : sumaRecargosDto !== undefined
          ? sumaRecargosDto
          : this.toNumber(detalleActual.totalRecargosAprobados, 0);

    return await this.prisma.$transaction(async (tx) => {
      await tx.proformaDetalle.update({
        where: { idDetalle },
        data: {
          ...(dto.nroTransporte !== undefined
            ? {
                nroTransporte: this.parseNroTransporteInt(
                  dto.nroTransporte,
                  detalleActual.orden.nroTransporte,
                ),
              }
            : {}),
          montoFleteAprobado,
          diferenciaFlete,
          totalRecargosAprobados,
          ...(dto.observacionViaje !== undefined
            ? { observacionViaje: dto.observacionViaje ? dto.observacionViaje.trim() : null }
            : {}),
        },
      });

      if (dto.recargos !== undefined) {
        await tx.proformaRecargo.deleteMany({ where: { idDetalle } });

        for (const rec of dto.recargos) {
          const recargoCreado = await tx.proformaRecargo.create({
            data: {
              idDetalle,
              idRecargo: rec.idRecargo || null,
              montoTotalAprobado: this.round2(this.toNumber(rec.montoTotalAprobado, 0)),
              estadoAprobacion: rec.estadoAprobacion ?? RecargoAprobacion.Aprobado,
            },
          });

          if (rec.idViajeRecargo) {
            await tx.guiaViajeRecargo.updateMany({
              where: { idViajeRecargo: rec.idViajeRecargo, idOrden: detalleActual.idOrden },
              data: {
                idProformaRecargo: recargoCreado.idProformaRecargo,
                estado:
                  rec.estadoAprobacion === RecargoAprobacion.Rechazado ? 'Rechazado' : 'Procesado',
              },
            });
          }
        }
      }

      await this.recalcularTotalesProforma(tx, detalleActual.idProforma);

      return await tx.proforma.findUnique({
        where: { idProforma: detalleActual.idProforma },
        include: this.proformaInclude,
      });
    });
  }

  /**
   * Elimina un detalle de proforma y recalcula los totales de la proforma padre.
   */
  async eliminarDetalle(idDetalle: string) {
    const detalleActual = await this.prisma.proformaDetalle.findUnique({
      where: { idDetalle },
      include: {
        proforma: { select: { idProforma: true, estado: true } },
      },
    });

    if (!detalleActual) {
      throw new NotFoundException(`Detalle de proforma con ID ${idDetalle} no fue encontrado.`);
    }

    if (detalleActual.proforma.estado === ProformaEstado.Facturada) {
      throw new BadRequestException('No se pueden eliminar detalles de una proforma Facturada.');
    }

    return await this.prisma.$transaction(async (tx) => {
      await tx.proformaDetalle.delete({ where: { idDetalle } });
      await this.recalcularTotalesProforma(tx, detalleActual.idProforma);

      return await tx.proforma.findUnique({
        where: { idProforma: detalleActual.idProforma },
        include: this.proformaInclude,
      });
    });
  }
}
