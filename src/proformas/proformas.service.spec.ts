import { describe, beforeEach, it, expect, vi } from 'vitest';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ProformaEstado } from '@prisma/client';
import axios from 'axios';
import { ProformasService } from './proformas.service.js';

vi.mock('axios', () => ({
  default: {
    post: vi.fn(),
  },
}));

describe('ProformasService', () => {
  let service: ProformasService;
  let prismaMock: any;
  let configMock: any;

  beforeEach(() => {
    vi.clearAllMocks();

    prismaMock = {
      cliente: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
      },
      guiaViaje: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        updateMany: vi.fn(),
      },
      puntoCargaDescarga: {
        findMany: vi.fn(),
      },
      proforma: {
        create: vi.fn(),
        findMany: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
      proformaDetalle: {
        create: vi.fn(),
        findMany: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
      proformaRecargo: {
        create: vi.fn(),
        deleteMany: vi.fn(),
      },
      guiaViajeRecargo: {
        updateMany: vi.fn(),
      },
      $transaction: vi.fn(async (cb: any) => cb(prismaMock)),
    };

    configMock = {
      get: vi.fn((key: string) => (key === 'EXTRACTOR_URL' ? 'http://127.0.0.1:8000' : undefined)),
    };

    service = new ProformasService(prismaMock, configMock);
  });

  describe('getProformaPreview', () => {
    it('concilia items extraídos del PDF con guias_viajes y detecta colisiones en proforma_detalles', async () => {
      const axiosPostMock = vi.spyOn(axios, 'post');
      axiosPostMock.mockResolvedValue({
        data: {
          total_registros: 2,
          totales_resumen: {
            flete_total: 250,
            peaje_total: 20,
            caleta_total: 10,
            otros_total: 5,
            total_sin_iva: 285,
          },
          items: [
            {
              pagina: 1,
              rif_transportista: 'J-12345678-9',
              liquidacion: '10045',
              pto_planif: '0704',
              centro: '0704',
              destinatario: 'CD Valencia',
              placa: 'A12BC3D',
              conductor: 'Juan Perez',
              flete: 150,
              monto_peaje: 15,
              monto_caleta: 10,
              monto_otros: 5,
              total_sin_iva: 180,
            },
            {
              pagina: 1,
              rif_transportista: 'J-12345678-9',
              liquidacion: '10046',
              pto_planif: '0704',
              centro: '0704',
              destinatario: 'CD Caracas',
              placa: 'B99XY1Z',
              conductor: 'Maria Lopez',
              flete: 100,
              monto_peaje: 5,
              monto_caleta: 0,
              monto_otros: 0,
              total_sin_iva: 105,
            },
          ],
        },
      });

      prismaMock.guiaViaje.findMany.mockResolvedValue([
        {
          idOrden: 'ord-1',
          nroTransporte: '10045',
          idCliente: 'cli-1',
          fechaProgramadaCarga: new Date('2026-11-10T10:00:00Z'),
          fechaEntregaEstimada: new Date('2026-11-10T18:00:00Z'),
          moneda: 'USD',
          montoFleteCliente: 140,
          estadoOrden: 'Entregado',
          estadoFacturacion: 'Sin_Facturar',
          fechaFacturacion: null,
          nroFactura: null,
          cliente: {
            idCliente: 'cli-1',
            razonSocial: 'Empresas Polar',
            nombreComercial: 'Polar',
            rif: 'J-00000001-0',
          },
          ruta: { idRuta: 'rut-1', nombreRuta: 'Planta - Valencia' },
          puntoOrigen: { idPunto: 'p1', codigoPuntoc: '0704', nombreSede: 'Planta' },
          puntoDestino: { idPunto: 'p2', codigoPuntoc: 'C010', nombreSede: 'CD Valencia' },
          vehiculoMotriz: { idVehiculo: 'v1', placa: 'A12BC3D' },
          conductor: { idConductor: 'c1', nombres: 'Juan', apellidos: 'Perez' },
          proformaDetalles: [],
          guiasViajesRecargos: [],
        },
        {
          idOrden: 'ord-2',
          nroTransporte: '10046',
          idCliente: 'cli-1',
          fechaProgramadaCarga: new Date('2026-11-12T10:00:00Z'),
          fechaEntregaEstimada: new Date('2026-11-12T18:00:00Z'),
          moneda: 'USD',
          montoFleteCliente: 100,
          estadoOrden: 'Entregado',
          estadoFacturacion: 'Facturado',
          fechaFacturacion: new Date('2026-11-15T00:00:00Z'),
          nroFactura: 'FAC-001',
          cliente: {
            idCliente: 'cli-1',
            razonSocial: 'Empresas Polar',
            nombreComercial: 'Polar',
            rif: 'J-00000001-0',
          },
          ruta: { idRuta: 'rut-2', nombreRuta: 'Planta - Caracas' },
          puntoOrigen: { idPunto: 'p1', codigoPuntoc: '0704', nombreSede: 'Planta' },
          puntoDestino: { idPunto: 'p3', codigoPuntoc: 'C020', nombreSede: 'CD Caracas' },
          vehiculoMotriz: { idVehiculo: 'v2', placa: 'B99XY1Z' },
          conductor: { idConductor: 'c2', nombres: 'Maria', apellidos: 'Lopez' },
          proformaDetalles: [
            {
              idDetalle: 'det-existente',
              idProforma: 'prof-anterior',
              montoFleteAprobado: 100,
              totalRecargosAprobados: 5,
              proforma: {
                nroProforma: 'PROF-2026-001',
                estado: ProformaEstado.Aprobada,
                nroFactura: null,
              },
            },
          ],
          guiasViajesRecargos: [],
        },
      ]);

      prismaMock.cliente.findMany.mockResolvedValue([
        {
          idCliente: 'cli-1',
          razonSocial: 'Empresas Polar',
          nombreComercial: 'Polar',
          rif: 'J-00000001-0',
          emailFacturacion: 'facturacion@polar.com',
        },
      ]);
      prismaMock.puntoCargaDescarga.findMany.mockResolvedValue([]);

      const preview = await service.getProformaPreview({
        originalname: 'proforma_noviembre.pdf',
        mimetype: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4'),
      });

      expect(axiosPostMock).toHaveBeenCalledWith(
        'http://127.0.0.1:8000/extract-proforma',
        expect.anything(),
        expect.objectContaining({ timeout: 30000 }),
      );
      expect(preview.totalRegistros).toBe(2);
      expect(preview.coincidentes).toBe(2);
      expect(preview.colisiones).toBe(1);
      expect(preview.nuevos).toBe(1);
      expect(preview.clienteDetectado?.idCliente).toBe('cli-1');
      expect(preview.fechasSugeridas).toEqual({
        fechaDesdeViajes: '2026-11-10',
        fechaHastaViajes: '2026-11-12',
      });
      expect(preview.items[0].diferenciaFlete).toBe(10);
      expect(preview.items[0].totalRecargosAprobados).toBe(30);
      expect(preview.items[0].seleccionado).toBe(true);
      expect(preview.items[1].colision).toBe(true);
      expect(preview.items[1].seleccionado).toBe(false);
    });
  });

  describe('saveConfirmedProforma', () => {
    it('omite órdenes en colisión y guarda los viajes válidos calculando totales', async () => {
      prismaMock.cliente.findUnique.mockResolvedValue({ idCliente: 'cli-1', razonSocial: 'Polar' });
      prismaMock.guiaViaje.findMany.mockResolvedValue([
        { idOrden: 'ord-1', nroTransporte: '10045', montoFleteCliente: 140 },
        { idOrden: 'ord-2', nroTransporte: '10046', montoFleteCliente: 100 },
      ]);
      prismaMock.proformaDetalle.findMany.mockResolvedValue([
        { idOrden: 'ord-2', proforma: { nroProforma: 'PROF-EXIST' } },
      ]);
      prismaMock.proforma.create.mockResolvedValue({ idProforma: 'prof-new' });
      prismaMock.proformaDetalle.create.mockResolvedValue({ idDetalle: 'det-new' });
      prismaMock.proforma.findUnique.mockResolvedValue({
        idProforma: 'prof-new',
        nroProforma: 'PROF-2026-002',
        nroFactura: 'FAC-2026-01',
        montoFletes: 150,
        montoRecargos: 30,
        montoDescuentos: 5,
        montoTotal: 175,
        detalles: [],
      });

      const res = await service.saveConfirmedProforma({
        nroProforma: 'PROF-2026-002',
        idCliente: 'cli-1',
        fechaFacturacion: '2026-11-20',
        nroFactura: 'FAC-2026-01',
        fechaDesdeViajes: '2026-11-01',
        fechaHastaViajes: '2026-11-15',
        montoDescuentos: 5,
        items: [
          {
            idOrden: 'ord-1',
            flete: 150,
            montoPeaje: 15,
            montoCaleta: 10,
            montoOtros: 5,
          },
          {
            idOrden: 'ord-2',
            flete: 100,
          },
        ],
      });

      expect(res.success).toBe(true);
      expect(res.guardados).toBe(1);
      expect(res.omitidosPorColision).toBe(1);
      expect(prismaMock.proforma.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            nroProforma: 'PROF-2026-002',
            nroFactura: 'FAC-2026-01',
            montoFletes: 150,
            montoRecargos: 30,
            montoDescuentos: 5,
            montoTotal: 175,
          }),
        }),
      );
    });

    it('lanza BadRequestException si se marca Facturada sin nroFactura', async () => {
      prismaMock.cliente.findUnique.mockResolvedValue({ idCliente: 'cli-1', razonSocial: 'Polar' });
      prismaMock.guiaViaje.findMany.mockResolvedValue([
        { idOrden: 'ord-1', nroTransporte: '10045', montoFleteCliente: 140 },
      ]);
      prismaMock.proformaDetalle.findMany.mockResolvedValue([]);

      await expect(
        service.saveConfirmedProforma({
          nroProforma: 'PROF-2026-003',
          idCliente: 'cli-1',
          fechaFacturacion: '2026-11-20',
          fechaDesdeViajes: '2026-11-01',
          fechaHastaViajes: '2026-11-15',
          estado: ProformaEstado.Facturada,
          items: [{ idOrden: 'ord-1', flete: 150 }],
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('CRUD y reglas de negocio', () => {
    it('lanza NotFoundException al consultar una proforma inexistente', async () => {
      prismaMock.proforma.findUnique.mockResolvedValue(null);
      await expect(service.findOne('inexistente')).rejects.toThrow(NotFoundException);
    });

    it('impide eliminar una proforma en estado Facturada', async () => {
      prismaMock.proforma.findUnique.mockResolvedValue({
        idProforma: 'prof-1',
        estado: ProformaEstado.Facturada,
        detalles: [],
      });

      await expect(service.remove('prof-1')).rejects.toThrow(BadRequestException);
    });

    it('lanza ConflictException si al agregar un detalle la orden ya pertenece a otra proforma', async () => {
      prismaMock.proforma.findUnique.mockResolvedValue({
        idProforma: 'prof-1',
        estado: ProformaEstado.Borrador,
        detalles: [],
      });
      prismaMock.guiaViaje.findUnique.mockResolvedValue({
        idOrden: 'ord-1',
        nroTransporte: '10045',
        montoFleteCliente: 100,
      });
      prismaMock.proformaDetalle.findUnique.mockResolvedValue({
        idDetalle: 'det-dup',
        proforma: { nroProforma: 'PROF-OTRA' },
      });

      await expect(
        service.agregarDetalle('prof-1', {
          idOrden: 'ord-1',
          montoFleteAprobado: 100,
        }),
      ).rejects.toThrow(ConflictException);
    });
  });
});
