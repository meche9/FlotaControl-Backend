import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import FormData from 'form-data';
import axios from 'axios';

@Injectable()
export class LevantarProgramaService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly config: ConfigService,
    ) { }

    /**
     * Procesa el PDF mediante el microservicio extractor en Python
     * y valida cada viaje contra la tabla guias_viajes para detectar colisiones/duplicados.
     */
    async getSchedulePreview(file: any) {
        if (!file) {
            throw new HttpException('No se ha adjuntado ningún archivo PDF.', HttpStatus.BAD_REQUEST);
        }

        const formData = new FormData();
        formData.append('file', file.buffer, {
            filename: file.originalname,
            contentType: file.mimetype || 'application/pdf',
        });

        let rawTrips: any[] = [];

        const extractorUrl = this.config.get<string>('EXTRACTOR_URL') ?? 'http://127.0.0.1:8000';

        try {
            const pythonResponse = await axios.post(`${extractorUrl}/extract-schedule`, formData, {
                headers: { ...formData.getHeaders() },
                timeout: 30000,
            });

            rawTrips = pythonResponse.data.trips || [];
        } catch (error: unknown) {
            const err = error as any;
            const errorMsg = err.response?.data?.detail || err.message;
            throw new HttpException(
                `Error al procesar el PDF en el extractor: ${errorMsg}. Verifique que el servicio extractor esté en ejecución en el puerto 8000.`,
                HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }

        if (rawTrips.length === 0) {
            return {
                nombreArchivo: file.originalname,
                totalViajes: 0,
                colisiones: 0,
                nuevos: 0,
                trips: [],
                todosExisten: false,
                conductoresDisponibles: [],
                puntosDisponibles: [],
            };
        }

        // 1. Extraer los números de guía para validar contra la tabla guias_viajes
        const numerosGuia = rawTrips
            .map((t: any) => (t.guia_viaje || '').trim())
            .filter((n: string) => Boolean(n) && n !== 'S/N');

        // 2. Consultar guias_viajes existentes en la base de datos
        const guiasExistentes = await this.prisma.guiaViaje.findMany({
            where: {
                nroTransporte: {
                    in: numerosGuia,
                },
            },
            select: {
                idOrden: true,
                nroTransporte: true,
                estadoOrden: true,
                fisico: true,
                fechaProgramadaCarga: true,
                conductor: {
                    select: {
                        nombres: true,
                        apellidos: true,
                    },
                },
            },
        });

        const guiasMap = new Map<string, (typeof guiasExistentes)[0]>();
        for (const g of guiasExistentes) {
            if (g.nroTransporte) {
                guiasMap.set(g.nroTransporte.trim().toUpperCase(), g);
            }
        }

        // 3. Obtener puntos de carga/descarga, conductores y rutas registrados en el sistema
        const [puntosBd, conductoresBd, rutasBd] = await Promise.all([
            this.prisma.puntoCargaDescarga.findMany({
                where: { activo: true },
                select: {
                    idPunto: true,
                    codigoPuntoc: true,
                    nombreSede: true,
                    ciudad: true,
                    estado: true,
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
            this.prisma.conductor.findMany({
                where: { estado: 'Activo' },
                select: {
                    idConductor: true,
                    nombres: true,
                    apellidos: true,
                    telefono: true,
                    estado: true,
                    vehiculoHabitual: {
                        select: {
                            idVehiculo: true,
                            placa: true,
                            marca: true,
                            modelo: true,
                        },
                    },
                },
            }),
            this.prisma.ruta.findMany({
                where: { activo: true },
                select: {
                    idRuta: true,
                    nombreRuta: true,
                    idPuntoOrigen: true,
                    idPuntoDestino: true,
                    montoTarifa: true,
                    distanciaKm: true,
                },
            }),
        ]);

        const normalizarCodigoPunto = (cod?: string | null) =>
            (cod || '').trim().toUpperCase().replace(/-[A-Z0-9]+$/, '');

        const normalizarTextoPunto = (str?: string | null) =>
            (str || '')
                .toLowerCase()
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .replace(/[^a-z0-9\s]/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();

        const puntosPorCodigo = new Map<string, (typeof puntosBd)[0]>();
        const puntosPorNombre = new Map<string, (typeof puntosBd)[0]>();
        for (const p of puntosBd) {
            if (p.codigoPuntoc) {
                puntosPorCodigo.set(p.codigoPuntoc.trim().toUpperCase(), p);
            }
            if (p.nombreSede) {
                puntosPorNombre.set(p.nombreSede.trim().toUpperCase(), p);
            }
        }

        const rutasPorPar = new Map<string, (typeof rutasBd)[0]>();
        for (const r of rutasBd) {
            if (r.idPuntoOrigen && r.idPuntoDestino) {
                const key = `${r.idPuntoOrigen}_${r.idPuntoDestino}`;
                if (!rutasPorPar.has(key)) {
                    rutasPorPar.set(key, r);
                }
            }
        }

        const puntosCandidatos = (codRaw: string, nomRaw: string, idClientePreferido?: string | null) => {
            const cod = (codRaw || '').trim().toUpperCase();
            const codBase = normalizarCodigoPunto(cod);
            const nom = (nomRaw || '').trim().toUpperCase();
            const nomNorm = normalizarTextoPunto(nomRaw);

            const matches = puntosBd.filter((p) => {
                const pCod = (p.codigoPuntoc || '').trim().toUpperCase();
                const pCodBase = normalizarCodigoPunto(pCod);
                const pNom = (p.nombreSede || '').trim().toUpperCase();
                const pNomNorm = normalizarTextoPunto(p.nombreSede);

                if (cod && pCod && (pCod === cod || pCodBase === codBase || cod.includes(pCod) || pCod.includes(cod))) {
                    return true;
                }
                if (nom && pNom && (pNom === nom || pNomNorm === nomNorm || nom.includes(pNom) || pNom.includes(nom))) {
                    return true;
                }
                return false;
            });

            // Ordenar priorizando: 1) Mismo cliente, 2) Coincidencia exacta de código, 3) Coincidencia exacta de nombre
            matches.sort((a, b) => {
                const cliA = idClientePreferido && a.idCliente === idClientePreferido ? 1 : 0;
                const cliB = idClientePreferido && b.idCliente === idClientePreferido ? 1 : 0;
                if (cliA !== cliB) return cliB - cliA;

                const exCodA = cod && (a.codigoPuntoc || '').trim().toUpperCase() === cod ? 1 : 0;
                const exCodB = cod && (b.codigoPuntoc || '').trim().toUpperCase() === cod ? 1 : 0;
                if (exCodA !== exCodB) return exCodB - exCodA;

                const exNomA = nom && (a.nombreSede || '').trim().toUpperCase() === nom ? 1 : 0;
                const exNomB = nom && (b.nombreSede || '').trim().toUpperCase() === nom ? 1 : 0;
                return exNomB - exNomA;
            });

            return matches;
        };

        // 4. Mapear y formatear cada viaje con verificación de colisión
        const formattedTrips = rawTrips.map((trip: any, index: number) => {
            const nroGuia = (trip.guia_viaje || `TR-AUTO-${Date.now().toString().slice(-4)}-${index + 1}`).trim();
            const nroKey = nroGuia.toUpperCase();
            const colisionEncontrada = guiasMap.get(nroKey);
            const yaExiste = Boolean(colisionEncontrada);

            const codOrigen = (trip.cod_origen || '').trim().toUpperCase();
            const nomOrigen = (trip.punto_origen || '').trim().toUpperCase();
            const candidatosOrigen = puntosCandidatos(codOrigen, nomOrigen);
            let puntoOrigenBd = candidatosOrigen[0] || null;

            const codDestino = (trip.cod_destino || '').trim().toUpperCase();
            const nomDestino = (trip.punto_destino || '').trim().toUpperCase();
            const candidatosDestino = puntosCandidatos(codDestino, nomDestino, puntoOrigenBd?.idCliente);
            let puntoDestinoBd = candidatosDestino[0] || null;

            // Código de retorno sugerido
            const nroDigitos = nroGuia.replace(/[^0-9]/g, '').slice(-4) || String(9000 + index);
            const nroRetornoSugerido = `RET-${nroDigitos}-A`;

            // Verificar si existe la ruta en la tabla rutas (probando todas las combinaciones de puntos candidatos para origen y destino)
            let rutaEncontrada =
                puntoOrigenBd?.idPunto && puntoDestinoBd?.idPunto
                    ? rutasPorPar.get(`${puntoOrigenBd.idPunto}_${puntoDestinoBd.idPunto}`) || null
                    : null;

            if (!rutaEncontrada && candidatosOrigen.length > 0 && candidatosDestino.length > 0) {
                outerLoop: for (const candOrig of candidatosOrigen) {
                    for (const candDest of candidatosDestino) {
                        const rCand = rutasPorPar.get(`${candOrig.idPunto}_${candDest.idPunto}`);
                        if (rCand) {
                            rutaEncontrada = rCand;
                            puntoOrigenBd = candOrig;
                            puntoDestinoBd = candDest;
                            break outerLoop;
                        }
                    }
                }
            }
            const sinRuta = !rutaEncontrada;

            return {
                id: `trip-${randomUUID()}`,
                nroTransporte: nroGuia,
                idRuta: rutaEncontrada ? rutaEncontrada.idRuta : null,
                nombreRuta: rutaEncontrada ? rutaEncontrada.nombreRuta : null,
                sinRuta,
                origenSalida: {
                    codigo: (trip.cod_origen || '').trim() || (puntoOrigenBd ? puntoOrigenBd.codigoPuntoc : 'S/C'),
                    nombre: trip.punto_origen || (puntoOrigenBd ? puntoOrigenBd.nombreSede : 'Origen'),
                    idPunto: puntoOrigenBd ? puntoOrigenBd.idPunto : null,
                    idCliente: puntoOrigenBd ? puntoOrigenBd.idCliente : null,
                    clienteNombre: puntoOrigenBd?.cliente?.razonSocial || puntoOrigenBd?.cliente?.nombreComercial || null,
                    clienteRif: puntoOrigenBd?.cliente?.rif || null,
                },
                destinoLlegada: {
                    codigo: (trip.cod_destino || '').trim() || (puntoDestinoBd ? puntoDestinoBd.codigoPuntoc : 'S/C'),
                    nombre: trip.punto_destino || (puntoDestinoBd ? puntoDestinoBd.nombreSede : 'Destino'),
                    idPunto: puntoDestinoBd ? puntoDestinoBd.idPunto : null,
                },
                fechaProgramadaCarga: (trip.fecha_i || '').replace(/\./g, '/').trim(),
                horaProgramadaCarga: trip.hora_i || '',
                fechaEntregaEstimada: (trip.fecha_f || trip.fecha_i || '').replace(/\./g, '/').trim(),
                horaEntregaEstimada: trip.hora_f || trip.hora_i || '',
                conductorAsignado: null as any,
                idConductor: null as string | null,
                nroRetorno: nroRetornoSugerido,
                puntoRegreso: codOrigen ? `[${codOrigen}] ${trip.punto_origen || 'Planta Origen'}` : 'Planta Origen',
                estadoPendienteChofer: true,
                observacion: trip.observacion || '',
                fisico: Boolean(trip.fisico ?? false),
                // Bandera de verificación de existencia en guias_viajes
                yaExiste,
                colision: yaExiste,
                colisionDetalle: colisionEncontrada
                    ? {
                        idOrden: colisionEncontrada.idOrden,
                        estadoOrden: colisionEncontrada.estadoOrden,
                        fisico: colisionEncontrada.fisico,
                        fechaProgramadaCarga: colisionEncontrada.fechaProgramadaCarga,
                        conductorAsignado: colisionEncontrada.conductor
                            ? `${colisionEncontrada.conductor.nombres} ${colisionEncontrada.conductor.apellidos}`
                            : null,
                    }
                    : null,
            };
        });

        // 5. Determinar el cliente a partir del código o unidad de origen detectado
        let clienteDetectado: {
            idCliente: string;
            razonSocial: string;
            nombreComercial: string;
            rif: string;
        } | null = null;

        for (const t of formattedTrips) {
            if (t.origenSalida.idPunto) {
                const p = puntosBd.find((pt) => pt.idPunto === t.origenSalida.idPunto);
                if (p?.cliente) {
                    clienteDetectado = {
                        idCliente: p.cliente.idCliente,
                        razonSocial: p.cliente.razonSocial,
                        nombreComercial: p.cliente.nombreComercial || p.cliente.razonSocial,
                        rif: p.cliente.rif,
                    };
                    break;
                }
            }
        }

        // 6. Ordenar cronológicamente por fechaProgramadaCarga y horaProgramadaCarga
        const parseSortTimestamp = (dStr: string, tStr: string): number => {
            if (!dStr) return 9999999999999;
            const matchDMY = dStr.trim().match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})/);
            let y = 0, m = 0, d = 0;
            if (matchDMY) {
                d = parseInt(matchDMY[1], 10);
                m = parseInt(matchDMY[2], 10) - 1;
                y = parseInt(matchDMY[3], 10);
                if (y < 100) y += 2000;
            } else {
                const matchYMD = dStr.trim().match(/^(\d{4})[\/\-\.](\d{1,2})[\/\-\.](\d{1,2})/);
                if (matchYMD) {
                    y = parseInt(matchYMD[1], 10);
                    m = parseInt(matchYMD[2], 10) - 1;
                    d = parseInt(matchYMD[3], 10);
                }
            }
            let timeMins = 0;
            if (tStr) {
                const tMatch = tStr.trim().toUpperCase().match(/(\d{1,2}):(\d{2})/);
                if (tMatch) {
                    let h = parseInt(tMatch[1], 10);
                    const min = parseInt(tMatch[2], 10);
                    if (tStr.toUpperCase().includes('PM') && h < 12) h += 12;
                    if (tStr.toUpperCase().includes('AM') && h === 12) h = 0;
                    timeMins = h * 60 + min;
                }
            }
            if (y > 0) {
                return new Date(y, m, d).getTime() + timeMins * 60000;
            }
            return 9999999999999;
        };

        formattedTrips.sort((a, b) => {
            return parseSortTimestamp(a.fechaProgramadaCarga, a.horaProgramadaCarga) -
                parseSortTimestamp(b.fechaProgramadaCarga, b.horaProgramadaCarga);
        });

        const colisionesCount = formattedTrips.filter((t: any) => t.yaExiste).length;
        const sinRutaCount = formattedTrips.filter((t: any) => t.sinRuta).length;
        const nuevosCount = formattedTrips.filter((t: any) => !t.yaExiste && !t.sinRuta).length;

        return {
            nombreArchivo: file.originalname,
            totalViajes: formattedTrips.length,
            colisiones: colisionesCount,
            sinRuta: sinRutaCount,
            nuevos: nuevosCount,
            todosExisten: formattedTrips.length > 0 && colisionesCount === formattedTrips.length,
            clienteDetectado,
            trips: formattedTrips,
            conductoresDisponibles: conductoresBd.map((c: any) => ({
                idConductor: c.idConductor,
                nombreCompleto: `${c.nombres} ${c.apellidos}`,
                telefono: c.telefono,
                estado: c.estado,
                placaVehiculoHabitual: c.vehiculoHabitual?.placa || null,
                vehiculoHabitual: c.vehiculoHabitual
                    ? `${c.vehiculoHabitual.marca} ${c.vehiculoHabitual.modelo || ''} (${c.vehiculoHabitual.placa})`
                    : null,
            })),
            puntosDisponibles: puntosBd.map((p: any) => ({
                idPunto: p.idPunto,
                codigoPuntoc: p.codigoPuntoc,
                nombreSede: p.nombreSede,
                ciudad: p.ciudad,
                estado: p.estado,
                idCliente: p.idCliente,
                cliente: p.cliente
                    ? {
                        idCliente: p.cliente.idCliente,
                        razonSocial: p.cliente.razonSocial,
                        nombreComercial: p.cliente.nombreComercial || p.cliente.razonSocial,
                        rif: p.cliente.rif,
                    }
                    : null,
            })),
        };
    }

    /**
     * Guarda en la tabla guias_viajes únicamente los viajes confirmados que NO existan previamente.
     */
    async saveConfirmedSchedule(payload: any) {
        const rawTrips = Array.isArray(payload) ? payload : payload?.trips;

        if (!Array.isArray(rawTrips) || rawTrips.length === 0) {
            throw new HttpException('No se enviaron viajes para confirmar y guardar.', HttpStatus.BAD_REQUEST);
        }

        // 1. Extraer identificadores y verificar nuevamente colisiones directas en BD
        const numerosGuia = rawTrips
            .map((t: any) => (t.nroTransporte || '').trim())
            .filter((n: string) => Boolean(n) && n !== 'S/N');

        const guiasExistentes = await this.prisma.guiaViaje.findMany({
            where: {
                nroTransporte: {
                    in: numerosGuia,
                },
            },
            select: { nroTransporte: true },
        });

        const existingSet = new Set(guiasExistentes.map((g) => (g.nroTransporte || '').trim().toUpperCase()));

        // Filtrar solo los viajes que NO existen en guias_viajes
        const tripsToInsert = rawTrips.filter((t: any) => {
            const key = (t.nroTransporte || '').trim().toUpperCase();
            return !existingSet.has(key);
        });

        if (tripsToInsert.length === 0) {
            return {
                success: false,
                message: 'Todos los viajes seleccionados ya existen en la base de datos (guias_viajes). No se insertaron duplicados.',
                guardados: 0,
                omitidosPorColision: rawTrips.length,
            };
        }

        // 2. Obtener cliente por defecto si no está asignado
        const payloadIdCliente = payload?.idCliente || payload?.clienteDetectado?.idCliente;

        const [primerCliente, primerPunto] = await Promise.all([
            this.prisma.cliente.findFirst({
                orderBy: { fechaCreacion: 'asc' },
                select: { idCliente: true, razonSocial: true },
            }),
            this.prisma.puntoCargaDescarga.findFirst({ select: { idPunto: true, idCliente: true } }),
        ]);

        const idClienteFallback = payloadIdCliente || primerPunto?.idCliente || primerCliente?.idCliente;
        if (!idClienteFallback) {
            throw new HttpException(
                'No se puede registrar viajes en guias_viajes sin al menos un Cliente registrado en el sistema.',
                HttpStatus.PRECONDITION_FAILED,
            );
        }

        // Cache local para puntos y rutas durante este lote de inserción
        const puntosMap = new Map<string, string>();
        const rutasMap = new Map<string, { idRuta: string; tarifa: number } | null>();

        // 3. Insertar viajes válidos
        const creados: any[] = [];
        const viajesSinRuta: Array<{ nroTransporte: string; origen: string; destino: string }> = [];

        for (const trip of tripsToInsert) {
            // Resolver fechas de forma segura
            const parseDate = (dStr: string, tStr: string): Date => {
                if (!dStr || !dStr.trim()) return new Date();
                try {
                    const cleanDate = dStr.trim().replace(/\./g, '/').replace(/-/g, '/');
                    const parts = cleanDate.split('/');
                    if (parts.length === 3) {
                        let year = parseInt(parts[2], 10);
                        let month = parseInt(parts[1], 10) - 1;
                        let day = parseInt(parts[0], 10);
                        if (parts[0].length === 4) {
                            year = parseInt(parts[0], 10);
                            month = parseInt(parts[1], 10) - 1;
                            day = parseInt(parts[2], 10);
                        }
                        if (year < 100) year += 2000;
                        const timeParts = (tStr || '06:00').split(':');
                        let hours = parseInt(timeParts[0], 10) || 6;
                        const minutes = parseInt(timeParts[1], 10) || 0;
                        if (tStr && tStr.toUpperCase().includes('PM') && hours < 12) hours += 12;
                        if (tStr && tStr.toUpperCase().includes('AM') && hours === 12) hours = 0;
                        const d = new Date(Date.UTC(year, month, day, hours, minutes));
                        if (!isNaN(d.getTime())) return d;
                    }
                    const d = new Date(dStr);
                    if (!isNaN(d.getTime())) return d;
                    return new Date();
                } catch {
                    return new Date();
                }
            };

            const fechaCarga = parseDate(trip.fechaProgramadaCarga, trip.horaProgramadaCarga);
            const fechaEntrega = parseDate(
                trip.fechaEntregaEstimada || trip.fechaProgramadaCarga,
                trip.horaEntregaEstimada || trip.horaProgramadaCarga || '18:00'
            );

            const idCliente = trip.origenSalida?.idCliente || idClienteFallback;

            // Resolver punto de origen (SOLO si existe en puntos_carga_descarga)
            let idPuntoOrigen = trip.origenSalida?.idPunto;
            const codOrigen = (trip.origenSalida?.codigo || '').trim();
            const nomOrigen = (trip.origenSalida?.nombre || '').trim();

            if (!idPuntoOrigen && (codOrigen || nomOrigen)) {
                const cacheKey = `O_${codOrigen}_${nomOrigen}`;
                if (puntosMap.has(cacheKey)) {
                    idPuntoOrigen = puntosMap.get(cacheKey)!;
                } else {
                    const pEncontrado = await this.prisma.puntoCargaDescarga.findFirst({
                        where: {
                            OR: [
                                ...(codOrigen ? [{ codigoPuntoc: codOrigen }] : []),
                                ...(nomOrigen ? [{ nombreSede: nomOrigen }] : []),
                            ],
                        },
                        select: { idPunto: true },
                    });

                    if (pEncontrado) {
                        idPuntoOrigen = pEncontrado.idPunto;
                        puntosMap.set(cacheKey, idPuntoOrigen);
                    }
                }
            }

            // Resolver punto de destino (SOLO si existe en puntos_carga_descarga)
            let idPuntoDestino = trip.destinoLlegada?.idPunto;
            const codDestino = (trip.destinoLlegada?.codigo || '').trim();
            const nomDestino = (trip.destinoLlegada?.nombre || '').trim();

            if (!idPuntoDestino && (codDestino || nomDestino)) {
                const cacheKey = `D_${codDestino}_${nomDestino}`;
                if (puntosMap.has(cacheKey)) {
                    idPuntoDestino = puntosMap.get(cacheKey)!;
                } else {
                    const pEncontrado = await this.prisma.puntoCargaDescarga.findFirst({
                        where: {
                            OR: [
                                ...(codDestino ? [{ codigoPuntoc: codDestino }] : []),
                                ...(nomDestino ? [{ nombreSede: nomDestino }] : []),
                            ],
                        },
                        select: { idPunto: true },
                    });

                    if (pEncontrado) {
                        idPuntoDestino = pEncontrado.idPunto;
                        puntosMap.set(cacheKey, idPuntoDestino);
                    }
                }
            }

            const etiquetaOrigen = codOrigen && codOrigen !== 'S/C' ? `[${codOrigen}] ${nomOrigen || 'Origen'}` : (nomOrigen || 'Origen');
            const etiquetaDestino = codDestino && codDestino !== 'S/C' ? `[${codDestino}] ${nomDestino || 'Destino'}` : (nomDestino || 'Destino');

            if (!idPuntoOrigen || !idPuntoDestino) {
                viajesSinRuta.push({
                    nroTransporte: (trip.nroTransporte || 'S/N').trim(),
                    origen: etiquetaOrigen,
                    destino: etiquetaDestino,
                });
                continue;
            }

            // Verificar que exista la ruta en la tabla rutas que conecte origen y destino
            const rutaKey = `${idPuntoOrigen}_${idPuntoDestino}`;
            let rutaInfo = rutasMap.get(rutaKey);

            if (rutaInfo === undefined) {
                let rutaBd = await this.prisma.ruta.findFirst({
                    where: {
                        idPuntoOrigen,
                        idPuntoDestino,
                        activo: true,
                    },
                    select: { idRuta: true, montoTarifa: true, idPuntoOrigen: true, idPuntoDestino: true },
                });

                // Fallback si existe otro punto equivalente del mismo cliente (ej. C054 vs C054-P) que sí tiene la ruta creada
                if (!rutaBd) {
                    const [pOrigActual, pDestActual] = await Promise.all([
                        this.prisma.puntoCargaDescarga.findUnique({ where: { idPunto: idPuntoOrigen } }),
                        this.prisma.puntoCargaDescarga.findUnique({ where: { idPunto: idPuntoDestino } }),
                    ]);
                    const codOrigBase = (pOrigActual?.codigoPuntoc || codOrigen || '').trim().toUpperCase().replace(/-[A-Z0-9]+$/, '');
                    const codDestBase = (pDestActual?.codigoPuntoc || codDestino || '').trim().toUpperCase().replace(/-[A-Z0-9]+$/, '');
                    const nomOrigClean = (pOrigActual?.nombreSede || nomOrigen || '').trim();
                    const nomDestClean = (pDestActual?.nombreSede || nomDestino || '').trim();

                    const rutasCliente = await this.prisma.ruta.findMany({
                        where: { activo: true },
                        include: { puntoOrigen: true, puntoDestino: true },
                    });

                    const normTxt = (s?: string | null) =>
                        (s || '')
                            .toLowerCase()
                            .normalize('NFD')
                            .replace(/[\u0300-\u036f]/g, '')
                            .replace(/[^a-z0-9\s]/g, ' ')
                            .replace(/\s+/g, ' ')
                            .trim();

                    const coincidePto = (pRuta: any, idPto: string, codBase: string, nomClean: string) => {
                        if (!pRuta) return false;
                        if (pRuta.idPunto === idPto) return true;
                        const rCodBase = (pRuta.codigoPuntoc || '').trim().toUpperCase().replace(/-[A-Z0-9]+$/, '');
                        if (codBase && rCodBase && codBase === rCodBase) return true;
                        const nA = normTxt(nomClean);
                        const nB = normTxt(pRuta.nombreSede);
                        if (nA && nB && (nA === nB || nA.includes(nB) || nB.includes(nA))) return true;
                        return false;
                    };

                    const candidata =
                        rutasCliente.find(
                            (r) =>
                                r.idCliente === idCliente &&
                                coincidePto(r.puntoOrigen, idPuntoOrigen, codOrigBase, nomOrigClean) &&
                                coincidePto(r.puntoDestino, idPuntoDestino, codDestBase, nomDestClean)
                        ) ||
                        rutasCliente.find(
                            (r) =>
                                coincidePto(r.puntoOrigen, idPuntoOrigen, codOrigBase, nomOrigClean) &&
                                coincidePto(r.puntoDestino, idPuntoDestino, codDestBase, nomDestClean)
                        );

                    if (candidata) {
                        rutaBd = {
                            idRuta: candidata.idRuta,
                            montoTarifa: candidata.montoTarifa,
                            idPuntoOrigen: candidata.idPuntoOrigen,
                            idPuntoDestino: candidata.idPuntoDestino,
                        };
                    }
                }

                if (rutaBd) {
                    if (rutaBd.idPuntoOrigen) idPuntoOrigen = rutaBd.idPuntoOrigen;
                    if (rutaBd.idPuntoDestino) idPuntoDestino = rutaBd.idPuntoDestino;
                    rutaInfo = {
                        idRuta: rutaBd.idRuta,
                        tarifa: Number(rutaBd.montoTarifa || 0.0),
                    };
                } else {
                    rutaInfo = null;
                }
                rutasMap.set(rutaKey, rutaInfo);
            }

            // Si la ruta no existe en la tabla rutas, NO permitir registrar este viaje
            if (!rutaInfo) {
                viajesSinRuta.push({
                    nroTransporte: (trip.nroTransporte || 'S/N').trim(),
                    origen: etiquetaOrigen,
                    destino: etiquetaDestino,
                });
                continue;
            }

            // Resolver vehículos si el conductor tiene asignación habitual
            let idVehiculoMotriz: string | null = trip.idVehiculoMotriz || null;
            let idAcoplado: string | null = trip.idAcoplado || null;

            if (!idVehiculoMotriz && trip.idConductor) {
                const conductor = await this.prisma.conductor.findUnique({
                    where: { idConductor: trip.idConductor },
                    select: {
                        idVehiculoHabitual: true,
                        vehiculoHabitual: {
                            select: { idAcopladoActual: true },
                        },
                    },
                });
                if (conductor?.idVehiculoHabitual) {
                    idVehiculoMotriz = conductor.idVehiculoHabitual;
                }
                if (!idAcoplado && conductor?.vehiculoHabitual?.idAcopladoActual) {
                    idAcoplado = conductor.vehiculoHabitual.idAcopladoActual;
                }
            } else if (idVehiculoMotriz && !idAcoplado) {
                const vehiculo = await this.prisma.vehicle.findUnique({
                    where: { idVehiculo: idVehiculoMotriz },
                    select: { idAcopladoActual: true },
                });
                if (vehiculo?.idAcopladoActual) {
                    idAcoplado = vehiculo.idAcopladoActual;
                }
            }

            const idConductorInicial = trip.idConductor || null;
            const fechaAsignacionInicial = idConductorInicial ? new Date() : null;

            // Inserción en guias_viajes respetando el schema Prisma
            const guiaCreada = await this.prisma.guiaViaje.create({
                data: {
                    nroTransporte: (trip.nroTransporte || '').trim(),
                    idCliente,
                    idRuta: rutaInfo.idRuta,
                    idPuntoOrigen: idPuntoOrigen!,
                    idPuntoDestino: idPuntoDestino!,
                    idVehiculoMotriz,
                    idAcoplado,
                    idConductor: idConductorInicial,
                    fechaProgramadaCarga: fechaCarga,
                    fechaSalidaReal: null,
                    fechaEntregaEstimada: fechaEntrega,
                    fechaEntregaReal: null,
                    moneda: 'USD',
                    montoFleteCliente: rutaInfo.tarifa,
                    montoAnticipoConductor: 0.0,
                    montoGasoil: 0.0,
                    estadoFacturacion: 'Sin_Facturar',
                    fechaFacturacion: null,
                    nroFactura: null,
                    estadoOrden: 'Programado',
                    ...(fechaAsignacionInicial
                        ? {
                            fechaActualizacion: fechaAsignacionInicial,
                            prioridad: fechaAsignacionInicial,
                        }
                        : {
                            prioridad: null,
                        }),
                    fisico: Boolean(trip.fisico ?? false),
                    observaciones: (() => {
                        let obs = trip.observacion ?? trip.observaciones;
                        if ((!obs || !String(obs).trim()) && trip.id && String(trip.id).startsWith('manual')) {
                            obs = 'Viaje Adicional';
                        }
                        return obs && String(obs).trim() ? String(obs).trim().slice(0, 500) : null;
                    })(),
                },
                select: {
                    idOrden: true,
                    nroTransporte: true,
                    estadoOrden: true,
                    estadoFacturacion: true,
                    fechaFacturacion: true,
                    nroFactura: true,
                    montoFleteCliente: true,
                    montoGasoil: true,
                    fechaProgramadaCarga: true,
                    observaciones: true,
                    prioridad: true,
                    fisico: true,
                },
            });

            creados.push(guiaCreada);
        }

        if (creados.length === 0 && viajesSinRuta.length > 0) {
            const detalle = viajesSinRuta
                .slice(0, 3)
                .map((v) => `${v.nroTransporte} (${v.origen} → ${v.destino})`)
                .join(', ');
            throw new HttpException(
                `No se puede registrar el viaje porque la ruta no existe en la tabla rutas. Debe crear primero la ruta: ${detalle}${viajesSinRuta.length > 3 ? ` y ${viajesSinRuta.length - 3} más` : ''}.`,
                HttpStatus.BAD_REQUEST,
            );
        }

        const msgSinRuta =
            viajesSinRuta.length > 0
                ? ` Se omitieron ${viajesSinRuta.length} viaje(s) por no tener ruta creada en la tabla rutas.`
                : '';

        return {
            success: creados.length > 0,
            message: `Se han guardado ${creados.length} viajes en la tabla guias_viajes correctamente.${msgSinRuta}`,
            guardados: creados.length,
            omitidosPorColision: rawTrips.length - tripsToInsert.length,
            omitidosSinRuta: viajesSinRuta.length,
            viajesSinRuta,
            guias: creados,
        };
    }

    /**
     * Consulta viajes programados en la tabla guias_viajes según filtros de cliente e intervalo de fechas.
     */
    async getViajesProgramados(filter: {
        idCliente?: string;
        fechaInicio?: string;
        fechaFin?: string;
        estadoOrden?: string;
        fisico?: string | boolean;
    }) {
        const where: any = {};

        if (filter.idCliente && filter.idCliente.trim()) {
            where.idCliente = filter.idCliente.trim();
        }

        if (filter.estadoOrden && filter.estadoOrden.trim()) {
            const est = filter.estadoOrden.trim().toLowerCase();
            if (est === 'todos') {
                // Sin filtro por estadoOrden
            } else if (est === 'excluyendo_cancelados' || est === 'activos') {
                where.estadoOrden = { not: 'Cancelado' };
            } else if (est === 'programado,cancelado') {
                where.estadoOrden = { in: ['Programado', 'Cancelado'] };
            } else {
                where.estadoOrden = filter.estadoOrden.trim();
            }
        } else {
            where.estadoOrden = { in: ['Programado', 'Cancelado'] };
        }

        if (filter.fisico !== undefined && filter.fisico !== null && filter.fisico !== '') {
            where.fisico = filter.fisico === true || filter.fisico === 'true' || filter.fisico === '1';
        }

        if (filter.fechaInicio || filter.fechaFin) {
            where.fechaProgramadaCarga = {};
            if (filter.fechaInicio && filter.fechaInicio.trim()) {
                const fIni = filter.fechaInicio.trim().split(/[T\s]/)[0];
                const dInicio = new Date(`${fIni}T00:00:00.000Z`);
                where.fechaProgramadaCarga.gte = isNaN(dInicio.getTime()) ? new Date(filter.fechaInicio) : dInicio;
            }
            if (filter.fechaFin && filter.fechaFin.trim()) {
                const fFin = filter.fechaFin.trim().split(/[T\s]/)[0];
                const dFin = new Date(`${fFin}T23:59:59.999Z`);
                where.fechaProgramadaCarga.lte = isNaN(dFin.getTime()) ? new Date(filter.fechaFin) : dFin;
            }
        }

        return await this.prisma.guiaViaje.findMany({
            where,
            include: {
                cliente: {
                    select: {
                        idCliente: true,
                        razonSocial: true,
                        nombreComercial: true,
                        rif: true,
                        porcentajeTab: true,
                        porcentaje241: true,
                    },
                },
                puntoOrigen: true,
                puntoDestino: true,
                ruta: {
                    include: {
                        rutaRecargos: true,
                        rutaPeajes: {
                            where: { activo: true },
                            orderBy: { orden: 'asc' },
                        },
                    },
                },
                conductor: {
                    include: {
                        vehiculoHabitual: true,
                    },
                },
                vehiculoMotriz: {
                    include: {
                        clasificacion: true,
                    },
                },
                acoplado: {
                    include: {
                        clasificacion: true,
                    },
                },
                guiasViajesRecargos: {
                    include: {
                        recargo: true,
                    },
                    orderBy: {
                        fechaCreacion: 'asc',
                    },
                },
            },
            orderBy: {
                fechaProgramadaCarga: 'asc',
            },
        });
    }

    /**
     * Asigna o remueve un conductor a una orden de viaje en guias_viajes.
     * Registra automáticamente el vehículo motriz habitual y su acoplado actual (id_acoplado_actual de la tabla vehiculos).
     */
    async asignarConductor(
        idOrden: string,
        idConductor: string | null,
        idVehiculoMotrizParam?: string | null,
        idAcopladoParam?: string | null,
        actualizarPrioridad = true,
    ) {
        if (!idOrden) {
            throw new HttpException('idOrden es requerido', HttpStatus.BAD_REQUEST);
        }

        const guiaActual = await this.prisma.guiaViaje.findUnique({
            where: { idOrden },
            select: {
                idConductor: true,
                prioridad: true,
            },
        });

        if (!guiaActual) {
            throw new HttpException('Orden de viaje no encontrada', HttpStatus.NOT_FOUND);
        }

        const nuevoIdConductor = idConductor || null;
        let idVehiculoMotriz: string | null = null;
        let idAcoplado: string | null = null;

        if (nuevoIdConductor) {
            const conductor = await this.prisma.conductor.findUnique({
                where: { idConductor: nuevoIdConductor },
                select: {
                    idVehiculoHabitual: true,
                    vehiculoHabitual: {
                        select: {
                            idVehiculo: true,
                            idAcopladoActual: true,
                        },
                    },
                },
            });
            if (!conductor) {
                throw new HttpException(`El conductor con ID '${nuevoIdConductor}' no existe en la base de datos`, HttpStatus.BAD_REQUEST);
            }
            idVehiculoMotriz = conductor.idVehiculoHabitual || idVehiculoMotrizParam || null;
            idAcoplado = conductor.vehiculoHabitual?.idAcopladoActual || idAcopladoParam || null;

            if (idVehiculoMotriz && !idAcoplado) {
                const vehiculo = await this.prisma.vehicle.findUnique({
                    where: { idVehiculo: idVehiculoMotriz },
                    select: { idAcopladoActual: true },
                });
                idAcoplado = vehiculo?.idAcopladoActual || null;
            }
        }

        const dataUpdate: {
            idConductor: string | null;
            idVehiculoMotriz: string | null;
            idAcoplado: string | null;
            fechaActualizacion?: Date;
            prioridad?: Date | null;
        } = {
            idConductor: nuevoIdConductor,
            idVehiculoMotriz,
            idAcoplado,
        };

        if (actualizarPrioridad) {
            const ahora = new Date();
            dataUpdate.fechaActualizacion = ahora;
            dataUpdate.prioridad = ahora;
        }

        try {
            return await this.prisma.guiaViaje.update({
                where: { idOrden },
                data: dataUpdate,
                include: {
                    conductor: {
                        include: {
                            vehiculoHabitual: true,
                        },
                    },
                    vehiculoMotriz: true,
                    acoplado: true,
                },
            });
        } catch (error: any) {
            throw new HttpException(
                `Error actualizando conductor en orden de viaje: ${error?.message || error}`,
                HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }
    }

    /**
     * Libera todas las asignaciones programadas de un conductor específico.
     */
    async liberarConductor(idConductor: string, actualizarPrioridad = false) {
        if (!idConductor) {
            throw new HttpException('idConductor es requerido', HttpStatus.BAD_REQUEST);
        }

        const ahora = actualizarPrioridad ? new Date() : null;

        const resultado = await this.prisma.guiaViaje.updateMany({
            where: {
                idConductor,
                estadoOrden: 'Programado',
            },
            data: {
                idConductor: null,
                idVehiculoMotriz: null,
                idAcoplado: null,
                ...(actualizarPrioridad && ahora
                    ? {
                        fechaActualizacion: ahora,
                        prioridad: ahora,
                    }
                    : {}),
            },
        });

        return {
            count: resultado.count,
            ...(ahora ? { prioridad: ahora } : {}),
        };
    }

    /**
     * Actualiza las observaciones de una orden de viaje en guias_viajes.
     */
    async actualizarObservacion(
        idOrden: string,
        observaciones: string | null,
        actualizarPrioridad = false,
    ) {
        if (!idOrden) {
            throw new HttpException('idOrden es requerido', HttpStatus.BAD_REQUEST);
        }

        const ahora = actualizarPrioridad ? new Date() : null;

        return await this.prisma.guiaViaje.update({
            where: { idOrden },
            data: {
                observaciones: observaciones && String(observaciones).trim() ? String(observaciones).trim().slice(0, 500) : null,
                ...(actualizarPrioridad && ahora
                    ? {
                        fechaActualizacion: ahora,
                        prioridad: ahora,
                    }
                    : {}),
            },
        });
    }

    /**
     * Cancela una orden de viaje en guias_viajes estableciendo estadoOrden a Cancelado y guardando observación.
     */
    async cancelarViaje(
        idOrden: string,
        observacion?: string,
        actualizarPrioridad = false,
    ) {
        if (!idOrden) {
            throw new HttpException('idOrden es requerido', HttpStatus.BAD_REQUEST);
        }

        const guia = await this.prisma.guiaViaje.findUnique({
            where: { idOrden },
        });

        if (!guia) {
            throw new HttpException('La orden de viaje no existe.', HttpStatus.NOT_FOUND);
        }

        const obsActual = guia.observaciones ? guia.observaciones.trim() : '';
        const obsMotivo = observacion && observacion.trim() ? observacion.trim() : 'Cancelado desde consola de asignación';
        const nuevaObservacion = obsActual && !obsActual.startsWith(obsMotivo)
            ? `${obsMotivo} | Previo: ${obsActual}`.slice(0, 500)
            : obsMotivo.slice(0, 500);

        const ahora = actualizarPrioridad ? new Date() : null;

        return await this.prisma.guiaViaje.update({
            where: { idOrden },
            data: {
                estadoOrden: 'Cancelado',
                observaciones: nuevaObservacion,
                idConductor: null,
                idVehiculoMotriz: null,
                idAcoplado: null,
                ...(actualizarPrioridad && ahora
                    ? {
                        fechaActualizacion: ahora,
                        prioridad: ahora,
                    }
                    : {}),
            },
        });
    }

    /**
     * Actualiza el estado fisico de una orden de viaje en guias_viajes (documento fisico recibido).
     */
    async actualizarFisico(
        idOrden: string,
        fisico: boolean,
        actualizarPrioridad = false,
    ) {
        if (!idOrden) {
            throw new HttpException('idOrden es requerido', HttpStatus.BAD_REQUEST);
        }

        const guia = await this.prisma.guiaViaje.findUnique({
            where: { idOrden },
            select: { idOrden: true },
        });

        if (!guia) {
            throw new HttpException(`La orden de viaje con ID '${idOrden}' no existe.`, HttpStatus.NOT_FOUND);
        }

        const ahora = actualizarPrioridad ? new Date() : null;

        return await this.prisma.guiaViaje.update({
            where: { idOrden },
            data: {
                fisico: Boolean(fisico),
                ...(actualizarPrioridad && ahora
                    ? {
                        fechaActualizacion: ahora,
                        prioridad: ahora,
                    }
                    : {}),
            },
        });
    }

    /**
     * Actualiza los campos monto_anticipo_conductor y (opcionalmente) monto_gasoil de una orden de viaje en guias_viajes.
     */
    async actualizarAnticipo(
        idOrden: string,
        montoAnticipoConductor: number | string,
        _moneda?: string,
        montoGasoil?: number | string,
    ) {
        if (!idOrden) {
            throw new HttpException('idOrden es requerido', HttpStatus.BAD_REQUEST);
        }

        const guia = await this.prisma.guiaViaje.findUnique({
            where: { idOrden },
            select: { idOrden: true },
        });

        if (!guia) {
            throw new HttpException(`La orden de viaje con ID '${idOrden}' no existe.`, HttpStatus.NOT_FOUND);
        }

        const montoNum = Math.max(0, Number(montoAnticipoConductor) || 0);
        const data: { montoAnticipoConductor: number; montoGasoil?: number } = {
            montoAnticipoConductor: montoNum,
        };
        if (montoGasoil !== undefined) {
            data.montoGasoil = Math.max(0, Number(montoGasoil) || 0);
        }

        return await this.prisma.guiaViaje.update({
            where: { idOrden },
            data,
        });
    }

    /**
     * Actualiza el estado de facturación, la fecha de facturación y el número de factura de una orden de viaje en guias_viajes.
     */
    async actualizarFacturacion(
        idOrden: string,
        estadoFacturacion: 'Sin_Facturar' | 'Facturado' | 'Cobrado' = 'Facturado',
        fechaFacturacion?: string | null,
        nroFactura?: string | null,
    ) {
        if (!idOrden) {
            throw new HttpException('idOrden es requerido', HttpStatus.BAD_REQUEST);
        }

        const estadosValidos = ['Sin_Facturar', 'Facturado', 'Cobrado'] as const;
        const estadoFinal = estadosValidos.includes(estadoFacturacion as any)
            ? estadoFacturacion
            : 'Facturado';

        const guia = await this.prisma.guiaViaje.findUnique({
            where: { idOrden },
            select: { idOrden: true },
        });

        if (!guia) {
            throw new HttpException(`La orden de viaje con ID '${idOrden}' no existe.`, HttpStatus.NOT_FOUND);
        }

        let fechaFinal: Date | null = null;
        let nroFacturaFinal: string | null = null;
        if (estadoFinal === 'Sin_Facturar') {
            fechaFinal = null;
            nroFacturaFinal = null;
        } else {
            if (!fechaFacturacion || !String(fechaFacturacion).trim()) {
                throw new HttpException('La fecha de facturación es obligatoria.', HttpStatus.BAD_REQUEST);
            }
            const raw = String(fechaFacturacion).trim();
            const matchYmd = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
            if (matchYmd) {
                fechaFinal = new Date(`${raw}T12:00:00.000Z`);
            } else {
                fechaFinal = new Date(raw);
            }

            if (isNaN(fechaFinal.getTime())) {
                throw new HttpException('La fecha de facturación proporcionada no es válida.', HttpStatus.BAD_REQUEST);
            }

            const nroLimpio = nroFactura ? String(nroFactura).trim() : '';
            if (!nroLimpio) {
                throw new HttpException('El número de factura es obligatorio.', HttpStatus.BAD_REQUEST);
            }
            if (nroLimpio.length > 40) {
                throw new HttpException('El número de factura no puede exceder los 40 caracteres.', HttpStatus.BAD_REQUEST);
            }
            nroFacturaFinal = nroLimpio;
        }

        return await this.prisma.guiaViaje.update({
            where: { idOrden },
            data: {
                estadoFacturacion: estadoFinal,
                fechaFacturacion: fechaFinal,
                nroFactura: nroFacturaFinal,
            },
        });
    }

    /**
     * Asigna o actualiza recursos (vehículo motriz / chuto, acoplado / batea, conductor) a un viaje.
     */
    async asignarRecursos(body: {
        idOrden: string;
        idVehiculoMotriz?: string | null;
        idAcoplado?: string | null;
        idConductor?: string | null;
    }) {
        const { idOrden, idVehiculoMotriz, idAcoplado, idConductor } = body;
        if (!idOrden) {
            throw new HttpException('idOrden es requerido', HttpStatus.BAD_REQUEST);
        }

        const guia = await this.prisma.guiaViaje.findUnique({ where: { idOrden } });
        if (!guia) {
            throw new HttpException('Orden de viaje no encontrada', HttpStatus.NOT_FOUND);
        }

        const data: any = {};
        if (idVehiculoMotriz !== undefined) data.idVehiculoMotriz = idVehiculoMotriz || null;
        if (idAcoplado !== undefined) data.idAcoplado = idAcoplado || null;
        if (idConductor !== undefined) data.idConductor = idConductor || null;

        if (idConductor !== undefined) {
            if (data.idConductor) {
                const conductor = await this.prisma.conductor.findUnique({
                    where: { idConductor: data.idConductor },
                    select: {
                        idVehiculoHabitual: true,
                        vehiculoHabitual: {
                            select: { idAcopladoActual: true },
                        },
                    },
                });
                if (idVehiculoMotriz === undefined) {
                    data.idVehiculoMotriz = conductor?.idVehiculoHabitual || null;
                }
                if (idAcoplado === undefined) {
                    data.idAcoplado = conductor?.vehiculoHabitual?.idAcopladoActual || null;
                }
            } else {
                if (idVehiculoMotriz === undefined) data.idVehiculoMotriz = null;
                if (idAcoplado === undefined) data.idAcoplado = null;
            }
        } else if (data.idVehiculoMotriz && idAcoplado === undefined) {
            const vehiculo = await this.prisma.vehicle.findUnique({
                where: { idVehiculo: data.idVehiculoMotriz },
                select: { idAcopladoActual: true },
            });
            data.idAcoplado = vehiculo?.idAcopladoActual || null;
        }

        return await this.prisma.guiaViaje.update({
            where: { idOrden },
            data,
            include: {
                cliente: true,
                puntoOrigen: true,
                puntoDestino: true,
                ruta: { include: { rutaRecargos: true } },
                conductor: { include: { vehiculoHabitual: true } },
                vehiculoMotriz: { include: { clasificacion: true } },
                acoplado: { include: { clasificacion: true } },
                guiasViajesRecargos: { include: { recargo: true } },
            },
        });
    }

    /**
     * Genera la plancha agregando un viaje de retorno debajo del viaje inicial,
     * permitiendo cambiar el punto de regreso y solicitando el ingreso de nro de transporte.
     */
    async crearViajeRetorno(data: {
        idOrdenOrigen: string;
        nroTransporte: string;
        idPuntoDestino?: string;
        fechaProgramadaCarga?: string;
        montoFlete?: number;
        observaciones?: string;
    }) {
        const { idOrdenOrigen, nroTransporte, idPuntoDestino, fechaProgramadaCarga, montoFlete, observaciones } = data;

        if (!idOrdenOrigen || !nroTransporte || !nroTransporte.trim()) {
            throw new HttpException('idOrdenOrigen y nroTransporte son obligatorios para generar la plancha de retorno', HttpStatus.BAD_REQUEST);
        }

        const guiaOriginal = await this.prisma.guiaViaje.findUnique({
            where: { idOrden: idOrdenOrigen },
            include: { puntoOrigen: true, puntoDestino: true },
        });

        if (!guiaOriginal) {
            throw new HttpException('La orden de viaje inicial no existe', HttpStatus.NOT_FOUND);
        }

        const nroTrim = nroTransporte.trim();
        const yaExiste = await this.prisma.guiaViaje.findUnique({
            where: { nroTransporte: nroTrim },
        });
        if (yaExiste) {
            throw new HttpException(`El Nº de Transporte '${nroTrim}' ya está registrado. Ingrese un número distinto.`, HttpStatus.CONFLICT);
        }

        // Origen del retorno (B) = Destino del viaje original
        const origenRetorno = guiaOriginal.idPuntoDestino;
        // Destino del retorno (C) = Seleccionado o por defecto el Origen del viaje original
        const destinoRetorno = (idPuntoDestino && idPuntoDestino.trim()) || guiaOriginal.idPuntoOrigen;

        // Buscar primero la ruta en sentido contrario (C -> B) que es la registrada en la tabla rutas
        const rutaContraria = await this.prisma.ruta.findFirst({
            where: {
                idPuntoOrigen: destinoRetorno,
                idPuntoDestino: origenRetorno,
            },
            orderBy: { activo: 'desc' },
        });

        // Buscar si existe ruta directa (B -> C) o usar la ruta contraria (C -> B) registrada
        let rutaRetorno =
            rutaContraria ||
            (await this.prisma.ruta.findFirst({
                where: {
                    idPuntoOrigen: origenRetorno,
                    idPuntoDestino: destinoRetorno,
                },
            }));

        const tarifaSegunRuta =
            rutaContraria?.montoTarifa !== undefined && rutaContraria?.montoTarifa !== null
                ? Number(rutaContraria.montoTarifa)
                : rutaRetorno?.montoTarifa !== undefined && rutaRetorno?.montoTarifa !== null
                    ? Number(rutaRetorno.montoTarifa)
                    : Number(guiaOriginal.montoFleteCliente || 0);

        const montoFleteFinal =
            montoFlete !== undefined && montoFlete !== null && !isNaN(Number(montoFlete))
                ? Number(montoFlete)
                : tarifaSegunRuta;

        if (!rutaRetorno) {
            const pOrig = await this.prisma.puntoCargaDescarga.findUnique({ where: { idPunto: origenRetorno } });
            const pDest = await this.prisma.puntoCargaDescarga.findUnique({ where: { idPunto: destinoRetorno } });
            const origNombre = pOrig ? `[${pOrig.codigoPuntoc || 'S/C'}] ${pOrig.nombreSede}` : 'Origen';
            const destNombre = pDest ? `[${pDest.codigoPuntoc || 'S/C'}] ${pDest.nombreSede}` : 'Destino';

            throw new HttpException(
                `La ruta entre ${destNombre} y ${origNombre} no existe en la tabla rutas. Debe crear primero esa ruta antes de registrar este viaje de retorno.`,
                HttpStatus.BAD_REQUEST,
            );
        }

        // Tomar exactamente la misma fecha_programada_carga del viaje inicial para todos los campos de fecha de la plancha
        const fechaBaseViaje = guiaOriginal.fechaProgramadaCarga
            ? new Date(guiaOriginal.fechaProgramadaCarga)
            : fechaProgramadaCarga
                ? new Date(fechaProgramadaCarga)
                : new Date();
        const fechaMismaViaje = isNaN(fechaBaseViaje.getTime()) ? new Date() : fechaBaseViaje;

        const retObsTag = `[RETORNO_DE:${guiaOriginal.idOrden}]`;
        const obsLimpia = observaciones ? observaciones.replace(/^\[RETORNO_DE:[^\]]+\]\s*/i, '').trim() : '';
        const finalObs = obsLimpia
            ? `${retObsTag} ${obsLimpia}`
            : `${retObsTag} Plancha de Retorno (Guía Inicial: ${guiaOriginal.nroTransporte || guiaOriginal.idOrden})`;

        const fechaAsignacionRetorno = guiaOriginal.prioridad ?? null;

        return await this.prisma.guiaViaje.create({
            data: {
                nroTransporte: nroTrim,
                idCliente: guiaOriginal.idCliente,
                idRuta: rutaRetorno.idRuta,
                idPuntoOrigen: origenRetorno,
                idPuntoDestino: destinoRetorno,
                idVehiculoMotriz: guiaOriginal.idVehiculoMotriz,
                idAcoplado: guiaOriginal.idAcoplado,
                idConductor: guiaOriginal.idConductor,
                fechaProgramadaCarga: fechaMismaViaje,
                fechaSalidaReal: fechaMismaViaje,
                fechaEntregaEstimada: fechaMismaViaje,
                fechaEntregaReal: fechaMismaViaje,
                moneda: 'USD',
                montoFleteCliente: montoFleteFinal,
                montoAnticipoConductor: 0,
                montoGasoil: 0,
                estadoFacturacion: 'Sin_Facturar',
                fechaFacturacion: null,
                nroFactura: null,
                estadoOrden: 'Programado',
                ...(fechaAsignacionRetorno
                    ? {
                        fechaActualizacion: fechaAsignacionRetorno,
                        prioridad: fechaAsignacionRetorno,
                    }
                    : {
                        prioridad: null,
                    }),
                fisico: false,
                observaciones: finalObs,
            },
            include: {
                cliente: true,
                puntoOrigen: true,
                puntoDestino: true,
                ruta: { include: { rutaRecargos: true } },
                conductor: { include: { vehiculoHabitual: true } },
                vehiculoMotriz: { include: { clasificacion: true } },
                acoplado: { include: { clasificacion: true } },
                guiasViajesRecargos: { include: { recargo: true } },
            },
        });
    }

    /**
     * Actualiza los datos de una plancha de retorno existente en guias_viajes,
     * recalculando la ruta y tarifa a partir de la ruta inversa (C -> B) si cambia el destino.
     */
    async actualizarViajeRetorno(data: {
        idOrden: string;
        nroTransporte: string;
        idPuntoDestino?: string;
        montoFlete?: number;
        observaciones?: string;
    }) {
        const { idOrden, nroTransporte, idPuntoDestino, montoFlete, observaciones } = data;

        if (!idOrden || !nroTransporte || !nroTransporte.trim()) {
            throw new HttpException('idOrden y nroTransporte son obligatorios para editar la plancha de retorno', HttpStatus.BAD_REQUEST);
        }

        const guiaPlancha = await this.prisma.guiaViaje.findUnique({
            where: { idOrden },
        });

        if (!guiaPlancha) {
            throw new HttpException('La plancha de retorno no existe', HttpStatus.NOT_FOUND);
        }

        const nroTrim = nroTransporte.trim();
        const colision = await this.prisma.guiaViaje.findFirst({
            where: {
                nroTransporte: nroTrim,
                NOT: { idOrden },
            },
        });

        if (colision) {
            throw new HttpException(`El Nº de Transporte '${nroTrim}' ya está registrado en otra guía.`, HttpStatus.CONFLICT);
        }

        const origenRetorno = guiaPlancha.idPuntoOrigen;
        const destinoRetorno = (idPuntoDestino && idPuntoDestino.trim()) || guiaPlancha.idPuntoDestino;

        // Buscar la ruta contraria (C -> B) registrada en la tabla rutas
        const rutaContraria = await this.prisma.ruta.findFirst({
            where: {
                idPuntoOrigen: destinoRetorno,
                idPuntoDestino: origenRetorno,
            },
            orderBy: { activo: 'desc' },
        });

        let rutaRetorno =
            rutaContraria ||
            (await this.prisma.ruta.findFirst({
                where: {
                    idPuntoOrigen: origenRetorno,
                    idPuntoDestino: destinoRetorno,
                },
            }));

        const tarifaSegunRuta =
            rutaContraria?.montoTarifa !== undefined && rutaContraria?.montoTarifa !== null
                ? Number(rutaContraria.montoTarifa)
                : rutaRetorno?.montoTarifa !== undefined && rutaRetorno?.montoTarifa !== null
                    ? Number(rutaRetorno.montoTarifa)
                    : Number(guiaPlancha.montoFleteCliente || 0);

        const montoFleteFinal =
            montoFlete !== undefined && montoFlete !== null && !isNaN(Number(montoFlete))
                ? Number(montoFlete)
                : tarifaSegunRuta;

        if (!rutaRetorno) {
            const pOrig = await this.prisma.puntoCargaDescarga.findUnique({ where: { idPunto: origenRetorno } });
            const pDest = await this.prisma.puntoCargaDescarga.findUnique({ where: { idPunto: destinoRetorno } });
            const origNombre = pOrig ? `[${pOrig.codigoPuntoc || 'S/C'}] ${pOrig.nombreSede}` : 'Origen';
            const destNombre = pDest ? `[${pDest.codigoPuntoc || 'S/C'}] ${pDest.nombreSede}` : 'Destino';

            throw new HttpException(
                `La ruta entre ${destNombre} y ${origNombre} no existe en la tabla rutas. Debe crear primero esa ruta antes de registrar este viaje.`,
                HttpStatus.BAD_REQUEST,
            );
        }

        const idRutaFinal = rutaRetorno.idRuta;

        // Preservar la etiqueta [RETORNO_DE:...] del viaje padre en las observaciones
        const matchTag = (guiaPlancha.observaciones || '').match(/^(\[RETORNO_DE:[^\]]+\])/);
        const retObsTag = matchTag ? matchTag[1] : '[RETORNO]';
        const obsLimpia = observaciones !== undefined
            ? observaciones.replace(/^\[RETORNO_DE:[^\]]+\]\s*/i, '').trim()
            : (guiaPlancha.observaciones || '').replace(/^\[RETORNO_DE:[^\]]+\]\s*/i, '').trim();
        const finalObs = obsLimpia ? `${retObsTag} ${obsLimpia}` : `${retObsTag} Plancha de Retorno`;

        return await this.prisma.guiaViaje.update({
            where: { idOrden },
            data: {
                nroTransporte: nroTrim,
                idPuntoDestino: destinoRetorno,
                idRuta: idRutaFinal,
                montoFleteCliente: montoFleteFinal,
                observaciones: finalObs,
            },
            include: {
                cliente: true,
                puntoOrigen: true,
                puntoDestino: true,
                ruta: { include: { rutaRecargos: true } },
                conductor: { include: { vehiculoHabitual: true } },
                vehiculoMotriz: { include: { clasificacion: true } },
                acoplado: { include: { clasificacion: true } },
                guiasViajesRecargos: { include: { recargo: true } },
            },
        });
    }

    /**
     * Elimina una plancha de retorno de guias_viajes siempre y cuando no esté facturada/cobrada
     * ni asociada a una proforma o a otra plancha dependiente.
     */
    async eliminarViajeRetorno(idOrden: string) {
        if (!idOrden || !idOrden.trim()) {
            throw new HttpException('idOrden es requerido', HttpStatus.BAD_REQUEST);
        }

        const guiaPlancha = await this.prisma.guiaViaje.findUnique({
            where: { idOrden },
            include: {
                proformaDetalles: {
                    select: { idProforma: true },
                },
            },
        });

        if (!guiaPlancha) {
            throw new HttpException('La plancha de retorno no existe.', HttpStatus.NOT_FOUND);
        }

        const obsTrim = (guiaPlancha.observaciones || '').trimStart();
        const esPlancha = /^\[RETORNO(_DE:[^\]]+)?\]/i.test(obsTrim);
        if (!esPlancha) {
            throw new HttpException(
                'Solo se pueden eliminar guías registradas como plancha de retorno.',
                HttpStatus.BAD_REQUEST,
            );
        }

        const yaFacturada =
            guiaPlancha.estadoFacturacion === 'Facturado' ||
            guiaPlancha.estadoFacturacion === 'Cobrado' ||
            Boolean(guiaPlancha.fechaFacturacion) ||
            Boolean(guiaPlancha.nroFactura);

        if (yaFacturada) {
            throw new HttpException(
                'No se puede eliminar una plancha que ya se encuentra facturada o cobrada.',
                HttpStatus.BAD_REQUEST,
            );
        }

        if (guiaPlancha.proformaDetalles && guiaPlancha.proformaDetalles.length > 0) {
            throw new HttpException(
                'No se puede eliminar la plancha porque ya está asociada a una proforma.',
                HttpStatus.BAD_REQUEST,
            );
        }

        const planchasHijas = await this.prisma.guiaViaje.count({
            where: {
                observaciones: {
                    startsWith: `[RETORNO_DE:${idOrden}]`,
                },
            },
        });

        if (planchasHijas > 0) {
            throw new HttpException(
                'No se puede eliminar la plancha porque tiene planchas adicionales asociadas. Elimine primero las planchas adicionales.',
                HttpStatus.BAD_REQUEST,
            );
        }

        await this.prisma.guiaViaje.delete({
            where: { idOrden },
        });

        return {
            success: true,
            idOrden,
            nroTransporte: guiaPlancha.nroTransporte,
        };
    }

    /**
     * Obtiene los recargos asignados a un viaje desde la tabla guias_viajes_recargos.
     */
    async getRecargosViaje(idOrden: string) {
        if (!idOrden) {
            throw new HttpException('idOrden es requerido', HttpStatus.BAD_REQUEST);
        }

        return await this.prisma.guiaViajeRecargo.findMany({
            where: { idOrden },
            include: {
                recargo: true,
            },
            orderBy: {
                fechaCreacion: 'asc',
            },
        });
    }

    /**
     * Sincroniza / guarda los recargos asignados a un viaje en la tabla guias_viajes_recargos.
     */
    async guardarRecargosViaje(
        idOrden: string,
        recargos: Array<{
            idViajeRecargo?: string;
            idRecargo?: string | null;
            idProformaRecargo?: string | null;
            concepto?: string;
            monto: number | string;
            moneda?: 'Bs' | 'USD';
            observaciones?: string | null;
            estado?: 'Pendiente' | 'Procesado' | 'Rechazado';
        }>,
    ) {
        if (!idOrden) {
            throw new HttpException('idOrden es requerido', HttpStatus.BAD_REQUEST);
        }

        const viaje = await this.prisma.guiaViaje.findUnique({
            where: { idOrden },
            include: { ruta: true, puntoOrigen: true, puntoDestino: true },
        });

        if (!viaje) {
            throw new HttpException('Orden de viaje no encontrada', HttpStatus.NOT_FOUND);
        }

        // Asegurar que la ruta vinculada en guias_viajes coincida con el origen y destino del viaje
        const esRetorno = (viaje.observaciones || '').trim().startsWith('[RETORNO_DE:');
        const coincideRutaDirecta =
            viaje.ruta &&
            viaje.ruta.idPuntoOrigen === viaje.idPuntoOrigen &&
            viaje.ruta.idPuntoDestino === viaje.idPuntoDestino;
        const coincideRutaInversa =
            esRetorno &&
            viaje.ruta &&
            viaje.ruta.idPuntoOrigen === viaje.idPuntoDestino &&
            viaje.ruta.idPuntoDestino === viaje.idPuntoOrigen;

        let idRutaEfectiva = viaje.idRuta;
        if (!coincideRutaDirecta && !coincideRutaInversa) {
            const rutaExacta = await this.prisma.ruta.findFirst({
                where: {
                    idPuntoOrigen: esRetorno ? viaje.idPuntoDestino : viaje.idPuntoOrigen,
                    idPuntoDestino: esRetorno ? viaje.idPuntoOrigen : viaje.idPuntoDestino,
                },
                orderBy: { activo: 'desc' },
            });
            if (rutaExacta) {
                idRutaEfectiva = rutaExacta.idRuta;
                await this.prisma.guiaViaje.update({
                    where: { idOrden },
                    data: { idRuta: idRutaEfectiva },
                });
            }
        }

        return await this.prisma.$transaction(async (tx) => {
            // Eliminar registros actuales para sincronizar la nueva lista completa
            await tx.guiaViajeRecargo.deleteMany({
                where: { idOrden },
            });

            if (Array.isArray(recargos) && recargos.length > 0) {
                for (const r of recargos) {
                    let idRecargoToUse = r.idRecargo || null;
                    const montoVal = Number(r.monto) || 0;

                    // Verificar si idRecargoToUse existe en rutas_recargos y pertenece a la ruta del viaje
                    if (idRecargoToUse) {
                        const existeEnRuta = await tx.rutaRecargo.findUnique({
                            where: { idRecargo: idRecargoToUse },
                            select: { idRecargo: true, idRuta: true },
                        });
                        if (!existeEnRuta || (idRutaEfectiva && existeEnRuta.idRuta !== idRutaEfectiva)) {
                            idRecargoToUse = null;
                        }
                    }

                    // Si se suministró concepto y no existe aún en rutas_recargos para la ruta efectiva, buscar o vincular en rutas_recargos
                    if (!idRecargoToUse && r.concepto && r.concepto.trim() && idRutaEfectiva) {
                        let rutaRec = await tx.rutaRecargo.findFirst({
                            where: {
                                idRuta: idRutaEfectiva,
                                concepto: { equals: r.concepto.trim() },
                            },
                        });

                        if (!rutaRec) {
                            rutaRec = await tx.rutaRecargo.create({
                                data: {
                                    idRuta: idRutaEfectiva,
                                    concepto: r.concepto.trim(),
                                    tipoCalculo: 'Monto_Fijo',
                                    valor: montoVal,
                                    moneda: r.moneda === 'Bs' ? 'Bs' : 'USD',
                                },
                            });
                        }
                        idRecargoToUse = rutaRec.idRecargo;
                    }

                    await tx.guiaViajeRecargo.create({
                        data: {
                            idOrden,
                            idRecargo: idRecargoToUse,
                            idProformaRecargo: r.idProformaRecargo || null,
                            monto: montoVal,
                            estado: r.estado || 'Pendiente',
                            observaciones: r.observaciones ? String(r.observaciones).trim() : null,
                        },
                    });
                }
            }

            return await tx.guiaViajeRecargo.findMany({
                where: { idOrden },
                include: {
                    recargo: true,
                },
                orderBy: {
                    fechaCreacion: 'asc',
                },
            });
        });
    }

    /**
     * Elimina un recargo individual de guias_viajes_recargos.
     */
    async eliminarRecargoViaje(idViajeRecargo: string) {
        if (!idViajeRecargo) {
            throw new HttpException('idViajeRecargo es requerido', HttpStatus.BAD_REQUEST);
        }

        return await this.prisma.guiaViajeRecargo.delete({
            where: { idViajeRecargo },
        });
    }

    /**
     * Catálogo combinado de recargos disponibles (de rutas_recargos y recargos_generales).
     */
    async getCatalogoRecargos(idRuta?: string) {
        const [generales, deRuta] = await Promise.all([
            this.prisma.recargoGeneral.findMany({ orderBy: { concepto: 'asc' } }),
            idRuta ? this.prisma.rutaRecargo.findMany({ where: { idRuta }, orderBy: { concepto: 'asc' } }) : Promise.resolve([]),
        ]);

        return {
            generales,
            deRuta,
        };
    }
}