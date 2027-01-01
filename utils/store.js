const FINANCE_STORAGE_KEY = 'roma_finanzas_state_v2';
const FINANCE_BUSINESS_STORAGE_PREFIX = 'roma_finanzas_state_v2_business_';

const FinanceContext = React.createContext(null);

function normalizeFinanceExpenseEntry(entry) {
    return {
        ...entry,
        type: normalizeExpenseType(entry?.type),
        rateToMain: toNumber(entry?.rateToMain),
        amountMain: toNumber(entry?.amountMain)
    };
}

function createInitialFinanceState() {
    const state = JSON.parse(JSON.stringify(INITIAL_DATA));
    const today = getTodayKey();

    state.incomeEntries = (state.incomeEntries || []).map((entry) => ({
        ...entry,
        date: entry.date || today
    }));

    state.expenseEntries = (state.expenseEntries || []).map((entry) => normalizeFinanceExpenseEntry({
        ...entry,
        date: entry.date || today
    }));

    state.costSheets = state.costSheets || [];
    state.inventoryMovements = state.inventoryMovements || [];
    state.pendingSync = state.pendingSync || [];
    state.lastSyncAt = state.lastSyncAt || '';
    state.syncStatus = state.syncStatus || 'idle';
    state.syncError = state.syncError || '';
    state.isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;

    return state;
}

function loadFinanceState() {
    try {
        const saved = window.localStorage.getItem(FINANCE_STORAGE_KEY)
            || window.localStorage.getItem('roma_finanzas_state_v1');
        if (!saved) return createInitialFinanceState();

        const parsed = JSON.parse(saved);
        return {
            ...createInitialFinanceState(),
            ...parsed,
            expenseEntries: (parsed.expenseEntries || []).map(normalizeFinanceExpenseEntry),
            pendingSync: parsed.pendingSync || [],
            lastSyncAt: parsed.lastSyncAt || '',
            syncStatus: parsed.syncStatus || ((parsed.pendingSync || []).length ? 'pending' : 'idle'),
            syncError: parsed.syncError || '',
            isOnline: navigator.onLine !== false
        };
    } catch (error) {
        console.warn('No se pudo cargar el estado local:', error);
        return createInitialFinanceState();
    }
}

function getBusinessStorageKey(businessId) {
    return `${FINANCE_BUSINESS_STORAGE_PREFIX}${businessId}`;
}

function hydrateFinanceState(savedState) {
    const parsed = savedState || {};
    return {
        ...createInitialFinanceState(),
        ...parsed,
        expenseEntries: (parsed.expenseEntries || []).map(normalizeFinanceExpenseEntry),
        pendingSync: parsed.pendingSync || [],
        lastSyncAt: parsed.lastSyncAt || '',
        syncStatus: parsed.syncStatus || ((parsed.pendingSync || []).length ? 'pending' : 'idle'),
        syncError: parsed.syncError || '',
        isOnline: navigator.onLine !== false
    };
}

function getBusinessInfoForState(business, fallbackBusiness = {}) {
    return {
        ...fallbackBusiness,
        id: business.id,
        name: business.nombre || business.name || fallbackBusiness.name || 'Mi negocio',
        email: business.email || fallbackBusiness.email || '',
        logoUrl: business.logo_url || business.logoUrl || fallbackBusiness.logoUrl || '',
        accessStatus: business.estado_finanzas || business.accessStatus || fallbackBusiness.accessStatus || 'activo',
        financeAccess: business.acceso_finanzas !== false && business.financeAccess !== false
    };
}

function loadBusinessFinanceState(business) {
    const cleanState = hydrateFinanceState({});
    if (!business?.id) return cleanState;

    try {
        const specificSaved = window.localStorage.getItem(getBusinessStorageKey(business.id));
        if (specificSaved) {
            const parsed = JSON.parse(specificSaved);
            return {
                ...hydrateFinanceState(parsed),
                business: getBusinessInfoForState(business, parsed.business)
            };
        }

        const legacySaved = window.localStorage.getItem(FINANCE_STORAGE_KEY)
            || window.localStorage.getItem('roma_finanzas_state_v1');
        if (legacySaved) {
            const parsed = JSON.parse(legacySaved);
            if (String(parsed.business?.id || '') === String(business.id)) {
                return {
                    ...hydrateFinanceState(parsed),
                    business: getBusinessInfoForState(business, parsed.business)
                };
            }
        }
    } catch (error) {
        console.warn('No se pudo cargar el estado local del negocio:', error);
    }

    return {
        ...cleanState,
        business: getBusinessInfoForState(business, cleanState.business),
        services: [],
        materials: [],
        incomeEntries: [],
        expenseEntries: [],
        costSheets: [],
        inventoryMovements: [],
        pendingSync: []
    };
}

function mergePendingItem(pending, item) {
    const withoutOpposite = (pending || []).filter((queued) => {
        if (queued.id !== item.id) return true;
        if (item.type === 'deleteIncome' && queued.type === 'income') return false;
        if (item.type === 'deleteExpense' && queued.type === 'expense') return false;
        if (item.type === 'deleteMaterial' && queued.type === 'material') return false;
        if (item.type === 'deleteCostSheet' && queued.type === 'costSheet') return false;
        if (item.type === 'deleteService' && queued.type === 'service') return false;
        return true;
    });
    // La version nueva de un cambio sustituye a la anterior SIN cambiar de sitio: el orden de subida
    // importa (un movimiento va despues de su producto).
    const nuevo = item.queuedAt ? item : { ...item, queuedAt: new Date().toISOString() };
    const igual = (queued) => queued.type === item.type && queued.id === item.id;
    return withoutOpposite.some(igual)
        ? withoutOpposite.map((queued) => (igual(queued) ? nuevo : queued))
        : [...withoutOpposite, nuevo];
}

function preserveLocalUnsyncedCollection(freshRows, localRows, pendingItems, options = {}) {
    const {
        saveType,
        deleteType,
        normalize = (entry) => entry,
        localFilter = () => true,
        remoteFilter = () => true,
        preferPendingLocal = false
    } = options;
    const pendingSaves = new Set((pendingItems || [])
        .filter((item) => item.type === saveType)
        .map((item) => String(item.id)));
    const pendingDeletes = new Set((pendingItems || [])
        .filter((item) => item.type === deleteType)
        .map((item) => String(item.id)));
    const rowsById = new Map();

    (freshRows || [])
        .map(normalize)
        .filter((entry) => entry?.id && remoteFilter(entry) && !pendingDeletes.has(String(entry.id)))
        .forEach((entry) => rowsById.set(String(entry.id), entry));

    (localRows || [])
        .map(normalize)
        .filter((entry) => entry?.id && localFilter(entry) && !pendingDeletes.has(String(entry.id)))
        .forEach((entry) => {
            const key = String(entry.id);
            if (pendingSaves.has(key) || (preferPendingLocal && !rowsById.has(key))) {
                rowsById.set(key, entry);
            }
        });

    return Array.from(rowsById.values());
}

function preserveLocalUnsyncedState(freshState, localState) {
    const pendingItems = localState.pendingSync || [];
    const incomeEntries = preserveLocalUnsyncedCollection(
        freshState.incomeEntries || [],
        localState.incomeEntries || [],
        pendingItems,
        {
            saveType: 'income',
            deleteType: 'deleteIncome',
            localFilter: (entry) => String(entry.id || '').startsWith('inc_')
        }
    );
    const expenseEntries = preserveLocalUnsyncedCollection(
        freshState.expenseEntries || [],
        localState.expenseEntries || [],
        pendingItems,
        {
            saveType: 'expense',
            deleteType: 'deleteExpense',
            normalize: normalizeFinanceExpenseEntry
        }
    );
    const materials = preserveLocalUnsyncedCollection(
        freshState.materials || [],
        localState.materials || [],
        pendingItems,
        { saveType: 'material', deleteType: 'deleteMaterial' }
    );
    const services = preserveLocalUnsyncedCollection(
        freshState.services || [],
        localState.services || [],
        pendingItems,
        { saveType: 'service', deleteType: 'deleteService' }
    );
    const costSheets = preserveLocalUnsyncedCollection(
        freshState.costSheets || [],
        localState.costSheets || [],
        pendingItems,
        { saveType: 'costSheet', deleteType: 'deleteCostSheet' }
    );
    const inventoryMovements = preserveLocalUnsyncedCollection(
        freshState.inventoryMovements || [],
        localState.inventoryMovements || [],
        pendingItems,
        { saveType: 'inventoryMovement', deleteType: 'deleteInventoryMovement' }
    );
    const pendingSync = pendingItems.filter((item) => {
        if (item.type === 'deleteIncome') return !incomeEntries.some((entry) => String(entry.id) === String(item.id));
        if (item.type === 'deleteExpense') return !expenseEntries.some((entry) => String(entry.id) === String(item.id));
        if (item.type === 'deleteMaterial') return !materials.some((material) => String(material.id) === String(item.id));
        if (item.type === 'deleteService') return !services.some((service) => String(service.id) === String(item.id));
        if (item.type === 'deleteCostSheet') return !costSheets.some((sheet) => String(sheet.id) === String(item.id));
        if (item.type === 'deleteInventoryMovement') return !inventoryMovements.some((movement) => String(movement.id) === String(item.id));
        return true;
    });

    return {
        ...freshState,
        incomeEntries,
        expenseEntries,
        materials,
        services,
        costSheets,
        inventoryMovements,
        pendingSync
    };
}

// omitir(materialId): productos que esta cita no debe tocar (ver
// planMaterialDeCitas). Los cobros anotados a mano no lo usan.
function planIncomeInventory(state, income, omitir = null) {
    const previousMovements = (state.inventoryMovements || []).filter((movement) => (
        String(movement.sourceIncomeId || '') === String(income.id)
    ));
    const materialsById = new Map((state.materials || []).map((material) => [String(material.id), { ...material }]));

    previousMovements.forEach((movement) => {
        const material = materialsById.get(String(movement.materialId));
        if (material) material.stock = Math.max(toNumber(material.stock) - toNumber(movement.quantity), 0);
    });

    const sheet = getApplicableCostSheet(income.serviceId, income.date, state.costSheets || []);
    const requestedUses = new Map();
    (sheet?.materialUsages || []).forEach((usage) => {
        const key = String(usage.materialId || '');
        if (!key) return;
        requestedUses.set(key, (requestedUses.get(key) || 0) + Math.max(toNumber(usage.quantity), 0));
    });

    const newMovements = [];
    requestedUses.forEach((usesUsed, materialId) => {
        const material = materialsById.get(materialId);
        if (!material || toNumber(material.stock) <= 0 || usesUsed <= 0) return;
        if (omitir && omitir(materialId)) return;
        const packageQuantity = usesUsed / Math.max(toNumber(material.uses), 1);
        const quantityOut = Math.min(packageQuantity, toNumber(material.stock));
        if (quantityOut <= 0) return;

        material.stock = Math.max(toNumber(material.stock) - quantityOut, 0);
        newMovements.push({
            id: `inv_${income.id}_${material.id}`,
            materialId: material.id,
            date: income.date,
            movementType: 'consumo_servicio',
            quantity: -quantityOut,
            note: `Consumo calculado para ${income.client || 'un servicio'}`,
            sourceIncomeId: income.id
        });
    });

    const newIds = new Set(newMovements.map((movement) => String(movement.id)));
    return {
        materials: Array.from(materialsById.values()),
        newMovements,
        deletedMovements: previousMovements.filter((movement) => !newIds.has(String(movement.id))),
        inventoryMovements: [
            ...newMovements,
            ...(state.inventoryMovements || []).filter((movement) => String(movement.sourceIncomeId || '') !== String(income.id))
        ]
    };
}

// Desde esta fecha cada cita de la agenda descuenta su material igual que un
// cobro anotado a mano. Antes solo lo hacian estos, y el aviso "se te acaba"
// no veia la mayoria de las citas (792 de 843 cobros del mes llegan de la
// agenda, medido el 05-12-2026). El pasado no se rehace: el stock que la duena
// tiene puesto ya refleja lo que gasto.
const DESCUENTO_AGENDA_DESDE = '2026-12-06';

// Las citas de la agenda que aun no descontaron su material, descontadas una
// tras otra sobre el mismo inventario. Una cita sin ficha o con productos sin
// stock no genera nada (y se vuelve a mirar en la proxima carga).
// Cuando la duena anota a mano cuanto tiene de un producto, ese numero ya
// cuenta lo gastado hasta ese dia: las citas de antes no lo tocan. Sin esto,
// anotar el stock por primera vez le restaba de golpe todas las citas viejas
// (78 citas de diciembre dejaban 2 frascos recien contados en 0,44).
// ponytail: si dos telefonos cargan la misma cita nueva a la vez, los dos
// crean el mismo movimiento (mismo id). El segundo que carga despues ya lo ve
// y no repite; el caso simultaneo exacto queda sin cubrir.
function planMaterialDeCitas(state) {
    const hoy = getTodayKey();
    const conMovimiento = new Set((state.inventoryMovements || [])
        .map((movement) => String(movement.sourceIncomeId || ''))
        .filter(Boolean));
    const citas = (state.incomeEntries || []).filter((entry) => (
        (entry.source === 'reserva' || entry.source === 'rservasroma')
        && String(entry.date || '') >= DESCUENTO_AGENDA_DESDE
        && String(entry.date || '') <= hoy
        && !conMovimiento.has(String(entry.id))
    ));

    const anotadoEl = new Map();
    (state.inventoryMovements || []).forEach((movement) => {
        if (movement.sourceIncomeId) return;
        const clave = String(movement.materialId);
        const dia = String(movement.date || '').slice(0, 10);
        if (dia > (anotadoEl.get(clave) || '')) anotadoEl.set(clave, dia);
    });

    let actual = state;
    const nuevos = [];
    citas.forEach((cita) => {
        const diaCita = String(cita.date || '').slice(0, 10);
        const plan = planIncomeInventory(actual, cita, (materialId) => diaCita < (anotadoEl.get(String(materialId)) || ''));
        if (!plan.newMovements.length) return;
        actual = { ...actual, materials: plan.materials, inventoryMovements: plan.inventoryMovements };
        nuevos.push(...plan.newMovements);
    });

    return {
        nuevos,
        cambiados: materialesConOtroStock(state.materials || [], actual.materials || [])
    };
}

// Un choque de version ("cambio en otro dispositivo") dejaba la cola atascada
// para siempre: ese cambio y todo lo de detras se quedaban sin subir. Ahora
// se reintenta una vez sin version y gana lo ultimo que se anoto en este
// telefono.
// ponytail: gana el ultimo que guarda. Si algun dia dos personas editan lo
// mismo a la vez y hace falta, se fusiona campo a campo.
async function subirConReintento(guardar, negocioId, registro) {
    try {
        return await guardar(negocioId, registro);
    } catch (error) {
        if (!/otro dispositivo/i.test(String(error?.message || ''))) throw error;
        return guardar(negocioId, { ...registro, version: null });
    }
}

// Sin respuesta en este tiempo, la pantalla sigue: el cambio ya esta en la cola.
const ROMA_ESPERA_GUARDADO_MS = 6000;

// Une lo que llega del servidor con lo que hay AHORA en el telefono (incluido lo anotado mientras cargaba).
function unirConServidor(current, freshState) {
    const merged = preserveLocalUnsyncedState(freshState, current);
    const pendientes = (merged.pendingSync || current.pendingSync || []).length;
    const configPendiente = (current.pendingSync || []).some((item) => item.type === 'config');
    return {
        ...current,
        ...merged,
        ...(configPendiente ? { config: current.config } : {}),
        loadingFinanceData: false,
        syncError: pendientes ? 'Quedan cambios en el teléfono. Toca sincronizar para subirlos.' : '',
        syncStatus: pendientes ? 'pending' : 'synced',
        isOnline: true,
        lastSyncAt: new Date().toISOString()
    };
}

function materialesConOtroStock(antes = [], despues = []) {
    return despues.filter((material) => {
        const original = antes.find((row) => String(row.id) === String(material.id));
        return original && toNumber(original.stock) !== toNumber(material.stock);
    });
}

function applyServerVersion(record, result) {
    if (!record || !result) return record;
    if (toNumber(result.version) > 0) record.version = toNumber(result.version);
    if (result.updated_at) record.updatedAt = result.updated_at;
    return record;
}

function FinanceProvider({ children }) {
    const [state, setState] = React.useState(loadFinanceState);
    const activeBusinessIdRef = React.useRef(null);
    const stateRef = React.useRef(state);

    React.useEffect(() => {
        stateRef.current = state;
    }, [state]);

    React.useEffect(() => {
        try {
            // Solo se guarda lo que ya se cargo del negocio (hydrated). El estado de arranque viene
            // vacio: guardarlo borraba lo del telefono y la cola de cambios sin subir.
            if (state.hydrated && state.business?.id) {
                const clave = getBusinessStorageKey(state.business.id);
                // IndexedDB primero y por su cuenta: aguanta mucho mas que
                // localStorage (unos 5 MB). Antes iba despues, y si localStorage
                // se llenaba el error cortaba aqui: no se guardaba ninguna copia.
                saveFinanceStateToIndexedDb(state.business.id, state).catch((error) => {
                    console.warn('No se pudo actualizar el respaldo IndexedDB:', error);
                });
                try {
                    window.localStorage.setItem(clave, JSON.stringify(state));
                    window.localStorage.setItem(`${clave}_updated_at`, new Date().toISOString());
                } catch (error) {
                    // Lleno: se quita la copia vieja para que al abrir mande la de IndexedDB.
                    console.warn('localStorage lleno; se sigue con la copia de IndexedDB:', error);
                    try {
                        window.localStorage.removeItem(clave);
                        window.localStorage.removeItem(`${clave}_updated_at`);
                    } catch (borrado) { /* nada mas que hacer */ }
                }
                window.localStorage.setItem(FINANCE_STORAGE_KEY, JSON.stringify({
                    business: state.business,
                    lastSyncAt: state.lastSyncAt,
                    syncStatus: state.syncStatus
                }));
            }
        } catch (error) {
            console.warn('No se pudo guardar el estado local:', error);
        }
    }, [state]);

    React.useEffect(() => {
        const updateOnlineStatus = () => {
            setState((current) => ({
                ...current,
                isOnline: navigator.onLine !== false
            }));
        };

        window.addEventListener('online', updateOnlineStatus);
        window.addEventListener('offline', updateOnlineStatus);
        updateOnlineStatus();

        return () => {
            window.removeEventListener('online', updateOnlineStatus);
            window.removeEventListener('offline', updateOnlineStatus);
        };
    }, []);

    const queueSync = React.useCallback((item, message) => {
        setState((current) => ({
            ...current,
            pendingSync: mergePendingItem(current.pendingSync || [], item),
            syncStatus: 'pending',
            syncError: message || 'Cambio guardado offline. Sincroniza cuando tengas internet.',
            isOnline: navigator.onLine !== false
        }));
    }, []);

    const quitarPendientes = React.useCallback((items) => {
        setState((current) => {
            const pendingSync = (current.pendingSync || []).filter((item) => !items.includes(item));
            return { ...current, pendingSync, syncStatus: pendingSync.length ? 'pending' : 'synced' };
        });
    }, []);

    // Primero a la cola (queda en el telefono aunque se cierre la app) y despues al servidor.
    // Solo sale de la cola cuando el servidor confirma. Devuelve true si confirmo a tiempo.
    const guardarEnServidor = React.useCallback((cambios, mensaje, trabajo) => {
        const items = cambios.map((cambio) => ({ ...cambio, queuedAt: new Date().toISOString() }));
        setState((current) => ({
            ...current,
            pendingSync: items.reduce(mergePendingItem, current.pendingSync || []),
            syncStatus: 'pending'
        }));
        const avisar = () => setState((current) => ({ ...current, syncError: mensaje }));

        const intento = (async () => {
            // Sin token (freno o sesion vencida) no se intenta: la via sin token "borra" sin borrar nada.
            if (!getRomaSessionToken()) throw new Error('Sin sesión activa con el servidor.');
            await trabajo();
            quitarPendientes(items);
            setState((current) => ({ ...current, syncError: '' }));
            return true;
        })().catch((error) => {
            console.error(mensaje, error);
            avisar();
            return false;
        });

        let reloj;
        const espera = new Promise((listo) => {
            reloj = setTimeout(() => { avisar(); listo(false); }, ROMA_ESPERA_GUARDADO_MS);
        });
        return Promise.race([intento, espera]).finally(() => clearTimeout(reloj));
    }, [quitarPendientes]);

    // Pone en el servidor la tasa de SU fecha a los cobros y gastos de la lista
    // (supabase/fase0-servidor-2-tasas.sql) y copia al telefono lo que cambio,
    // con su version nueva. No se hace con la configuracion sin subir (el
    // servidor calcularia con los tramos viejos) ni con filas en la cola (su
    // version cambiaria y la subida chocaria). Devuelve cuantas filas cambiaron,
    // o null si el servidor aun no tiene la funcion.
    const fijarTasasEnServidor = React.useCallback(async (cobroIds = [], gastoIds = []) => {
        const enCola = stateRef.current.pendingSync || [];
        if (enCola.some((item) => item.type === 'config')) return 0;
        const pendientes = new Set(enCola.map((item) => `${item.type}:${item.id}`));
        const cobros = cobroIds.filter((id) => !pendientes.has(`income:${id}`));
        const gastos = gastoIds.filter((id) => !pendientes.has(`expense:${id}`));
        if (!cobros.length && !gastos.length) return 0;

        const filasCobros = cobros.length ? await fijarTasasPorFechaEnServidor('income', cobros) : [];
        if (filasCobros === null) return null;
        const filasGastos = gastos.length ? await fijarTasasPorFechaEnServidor('expense', gastos) : [];
        if (filasGastos === null) return null;

        const cobroPorId = new Map(filasCobros.map((fila) => [String(fila.id), fila]));
        const gastoPorId = new Map(filasGastos.map((fila) => [String(fila.id), fila]));
        setState((current) => ({
            ...current,
            incomeEntries: (current.incomeEntries || []).map((row) => {
                const fila = cobroPorId.get(String(row.id));
                if (!fila) return row;
                return {
                    ...row,
                    rateToMain: toNumber(fila.rate_to_main),
                    amountMain: toNumber(fila.amount_main),
                    tipRateToMain: toNumber(fila.tip_rate_to_main),
                    tipAmountMain: toNumber(fila.tip_amount_main),
                    profitMain: toNumber(fila.profit_main),
                    margin: toNumber(fila.margin),
                    version: toNumber(fila.version) || row.version,
                    updatedAt: fila.updated_at || row.updatedAt
                };
            }),
            expenseEntries: (current.expenseEntries || []).map((row) => {
                const fila = gastoPorId.get(String(row.id));
                if (!fila) return row;
                return {
                    ...row,
                    rateToMain: toNumber(fila.rate_to_main),
                    amountMain: toNumber(fila.amount_main),
                    version: toNumber(fila.version) || row.version,
                    updatedAt: fila.updated_at || row.updatedAt
                };
            })
        }));
        return filasCobros.length + filasGastos.length;
    }, []);

    // Despues de cargar del servidor: lo que este alli con otra tasa que la de
    // su fecha se arregla solo (cobros nuevos con fecha pasada, citas de la
    // agenda, o tramos cambiados en Ajustes). No se espera: la pantalla sigue.
    const ponerTasasAlDia = React.useCallback((freshState) => {
        const { cobros, gastos } = idsConTasaPorFechaDesfasada(freshState || {});
        if (!cobros.length && !gastos.length) return;
        fijarTasasEnServidor(cobros, gastos).catch((error) => {
            console.warn('No se pudieron poner al día las tasas por fecha en el servidor:', error);
        });
    }, [fijarTasasEnServidor]);

    const pushPendingChanges = React.useCallback(async () => {
        const negocioId = activeBusinessIdRef.current;
        if (!negocioId) throw new Error('No hay negocio activo para sincronizar.');
        if (navigator.onLine === false) throw new Error('No hay conexión a internet.');

        const pending = stateRef.current.pendingSync || [];

        for (const item of pending) {
            if (!getRomaSessionToken()) {
                throw new Error('Tus cambios siguen guardados en el teléfono. Entra de nuevo o espera un momento.');
            }

            const guardado = {
                income: ['incomeEntries', saveRomaFinanceIncome],
                expense: ['expenseEntries', saveRomaFinanceExpense],
                material: ['materials', saveRomaFinanceMaterial],
                service: ['services', saveRomaFinanceService],
                costSheet: ['costSheets', saveRomaFinanceCostSheet],
                inventoryMovement: ['inventoryMovements', saveRomaFinanceInventoryMovement]
            }[item.type];
            const borrado = {
                deleteIncome: deleteRomaFinanceIncome,
                deleteExpense: deleteRomaFinanceExpense,
                deleteMaterial: deleteRomaFinanceMaterial,
                deleteService: deleteRomaFinanceService,
                deleteCostSheet: deleteRomaFinanceCostSheet,
                deleteInventoryMovement: deleteRomaFinanceInventoryMovement
            }[item.type];

            if (guardado) {
                const [coleccion, guardar] = guardado;
                const registro = (stateRef.current[coleccion] || []).find((row) => row.id === item.id);
                // Con la version nueva el siguiente guardado de este registro no choca.
                if (registro) applyServerVersion(registro, await subirConReintento(guardar, negocioId, registro));
            }
            if (borrado) await borrado(negocioId, item.id);
            if (item.type === 'config') {
                const config = stateRef.current.config;
                applyServerVersion(config, await subirConReintento(saveRomaFinanceConfig, negocioId, config));
            }

            // Lo que ya subio sale de la cola: reenviarlo choca por version y la dejaba atascada.
            quitarPendientes([item]);
        }
    }, [quitarPendientes]);

    const actions = React.useMemo(() => ({
        async addIncome(entry) {
            const existingEntry = (stateRef.current.incomeEntries || []).find((row) => String(row.id) === String(entry.id));
            const baseEntry = {
                ...(existingEntry || {}),
                ...entry,
                id: entry.id || makeId('inc'),
                date: entry.date || getTodayKey()
            };
            const savedEntry = buildIncomeFinancialSnapshot(
                baseEntry,
                stateRef.current.costSheets || [],
                stateRef.current.config
            );
            const inventoryPlan = planIncomeInventory(stateRef.current, savedEntry);
            const materialesCambiados = materialesConOtroStock(stateRef.current.materials, inventoryPlan.materials);

            setState((current) => ({
                ...current,
                incomeEntries: (current.incomeEntries || []).some((row) => String(row.id) === String(savedEntry.id))
                    ? (current.incomeEntries || []).map((row) => String(row.id) === String(savedEntry.id) ? savedEntry : row)
                    : [savedEntry, ...(current.incomeEntries || [])],
                materials: inventoryPlan.materials,
                inventoryMovements: inventoryPlan.inventoryMovements
            }));

            const negocioId = activeBusinessIdRef.current;
            if (negocioId) {
                await guardarEnServidor([
                    { type: 'income', id: savedEntry.id },
                    ...inventoryPlan.deletedMovements.map((movement) => ({ type: 'deleteInventoryMovement', id: movement.id })),
                    ...materialesCambiados.map((material) => ({ type: 'material', id: material.id })),
                    ...inventoryPlan.newMovements.map((movement) => ({ type: 'inventoryMovement', id: movement.id }))
                ], 'Cobro guardado en el teléfono. Se subirá cuando haya conexión.', async () => {
                    applyServerVersion(savedEntry, await saveRomaFinanceIncome(negocioId, savedEntry));
                    for (const movement of inventoryPlan.deletedMovements) {
                        await deleteRomaFinanceInventoryMovement(negocioId, movement.id);
                    }
                    for (const material of materialesCambiados) {
                        applyServerVersion(material, await saveRomaFinanceMaterial(negocioId, material));
                    }
                    for (const movement of inventoryPlan.newMovements) {
                        applyServerVersion(movement, await saveRomaFinanceInventoryMovement(negocioId, movement));
                    }
                });
            }

            return savedEntry;
        },

        async deleteIncome(id) {
            const linkedMovements = (stateRef.current.inventoryMovements || []).filter((movement) => String(movement.sourceIncomeId || '') === String(id));
            const restoredMaterials = (stateRef.current.materials || []).map((material) => {
                const returned = linkedMovements
                    .filter((movement) => String(movement.materialId) === String(material.id))
                    .reduce((sum, movement) => sum - toNumber(movement.quantity), 0);
                return returned > 0 ? { ...material, stock: toNumber(material.stock) + returned } : material;
            });
            const materialesCambiados = materialesConOtroStock(stateRef.current.materials, restoredMaterials);
            setState((current) => ({
                ...current,
                incomeEntries: (current.incomeEntries || []).filter((entry) => String(entry.id) !== String(id)),
                materials: restoredMaterials,
                inventoryMovements: (current.inventoryMovements || []).filter((movement) => String(movement.sourceIncomeId || '') !== String(id))
            }));

            const negocioId = activeBusinessIdRef.current;
            if (negocioId) {
                await guardarEnServidor([
                    { type: 'deleteIncome', id },
                    ...linkedMovements.map((movement) => ({ type: 'deleteInventoryMovement', id: movement.id })),
                    ...materialesCambiados.map((material) => ({ type: 'material', id: material.id }))
                ], 'Cobro eliminado en el teléfono. Se subirá cuando haya conexión.', async () => {
                    await deleteRomaFinanceIncome(negocioId, id);
                    for (const movement of linkedMovements) {
                        await deleteRomaFinanceInventoryMovement(negocioId, movement.id);
                    }
                    for (const material of materialesCambiados) {
                        applyServerVersion(material, await saveRomaFinanceMaterial(negocioId, material));
                    }
                });
            }
        },

        async addExpense(entry) {
            const existingEntry = (stateRef.current.expenseEntries || []).find((row) => String(row.id) === String(entry.id));
            const money = createMoneySnapshot(entry.amount, entry.currency, stateRef.current.config, entry.date || getTodayKey());
            const savedEntry = {
                ...(existingEntry || {}),
                ...entry,
                id: entry.id || makeId('exp'),
                date: entry.date || getTodayKey(),
                rateToMain: money.rateToMain,
                amountMain: money.amountMain
            };

            setState((current) => ({
                ...current,
                expenseEntries: (current.expenseEntries || []).some((row) => String(row.id) === String(savedEntry.id))
                    ? (current.expenseEntries || []).map((row) => String(row.id) === String(savedEntry.id) ? savedEntry : row)
                    : [savedEntry, ...(current.expenseEntries || [])]
            }));

            const negocioId = activeBusinessIdRef.current;
            if (negocioId) {
                await guardarEnServidor([{ type: 'expense', id: savedEntry.id }], 'Gasto guardado en el teléfono. Se subirá cuando haya conexión.', async () => {
                    applyServerVersion(savedEntry, await saveRomaFinanceExpense(negocioId, savedEntry));
                });
            }

            return savedEntry;
        },

        async deleteExpense(id) {
            setState((current) => ({
                ...current,
                expenseEntries: (current.expenseEntries || []).filter((item) => String(item.id) !== String(id))
            }));

            const negocioId = activeBusinessIdRef.current;
            if (negocioId) {
                await guardarEnServidor([{ type: 'deleteExpense', id }], 'Gasto eliminado en el teléfono. Se subirá cuando haya conexión.', 
                    () => deleteRomaFinanceExpense(negocioId, id));
            }
        },

        async saveMaterial(material) {
            const existingMaterial = (stateRef.current.materials || []).find((row) => String(row.id) === String(material.id));
            const purchaseMoney = createMoneySnapshot(material.cost, material.currency, stateRef.current.config);
            const savedMaterial = {
                ...(existingMaterial || {}),
                ...material,
                id: material.id || makeId('mat'),
                name: String(material.name || '').trim() || 'Material',
                cost: toNumber(material.cost),
                currency: material.currency || stateRef.current.config.mainCurrency || 'CUP',
                uses: Math.max(toNumber(material.uses), 1),
                costPerUse: getMaterialCostPerUse(material),
                unit: material.unit || 'uso',
                stock: toNumber(material.stock),
                purchaseRateToMain: purchaseMoney.rateToMain,
                purchaseCostMain: purchaseMoney.amountMain,
                lowStockThreshold: material.lowStockThreshold === '' || material.lowStockThreshold == null
                    ? null
                    : Math.max(toNumber(material.lowStockThreshold), 0)
            };

            // Si cambia cuanto tiene, queda anotado el dia: las citas de la
            // agenda anteriores a ese dia ya no descuentan de este producto.
            const cambioDeStock = savedMaterial.stock - toNumber(existingMaterial?.stock);
            const movement = cambioDeStock !== 0 ? {
                id: makeId('inv'),
                materialId: savedMaterial.id,
                date: getTodayKey(),
                movementType: cambioDeStock > 0 ? 'entrada' : 'salida',
                quantity: cambioDeStock,
                note: 'Cantidad anotada a mano'
            } : null;

            setState((current) => {
                const materials = current.materials || [];
                const exists = materials.some((item) => String(item.id) === String(savedMaterial.id));
                return {
                    ...current,
                    materials: exists
                        ? materials.map((item) => String(item.id) === String(savedMaterial.id) ? savedMaterial : item)
                        : [savedMaterial, ...materials],
                    inventoryMovements: movement
                        ? [movement, ...(current.inventoryMovements || [])]
                        : current.inventoryMovements
                };
            });

            const negocioId = activeBusinessIdRef.current;
            if (negocioId) {
                await guardarEnServidor([
                    { type: 'material', id: savedMaterial.id },
                    ...(movement ? [{ type: 'inventoryMovement', id: movement.id }] : [])
                ], 'Producto guardado en el teléfono. Se subirá cuando haya conexión.', async () => {
                    applyServerVersion(savedMaterial, await saveRomaFinanceMaterial(negocioId, savedMaterial));
                    if (movement) applyServerVersion(movement, await saveRomaFinanceInventoryMovement(negocioId, movement));
                });
            }

            return savedMaterial;
        },

        async deleteMaterial(id) {
            setState((current) => ({
                ...current,
                materials: (current.materials || []).filter((item) => String(item.id) !== String(id))
            }));

            const negocioId = activeBusinessIdRef.current;
            if (negocioId) {
                await guardarEnServidor([{ type: 'deleteMaterial', id }], 'Producto eliminado en el teléfono. Se subirá cuando haya conexión.', 
                    () => deleteRomaFinanceMaterial(negocioId, id));
            }
        },

        async adjustMaterialStock(id, quantityDelta, note = '') {
            const material = (stateRef.current.materials || []).find((item) => String(item.id) === String(id));
            if (!material) throw new Error('No se encontró el material.');

            const delta = toNumber(quantityDelta);
            if (delta === 0) throw new Error('Escribe una cantidad diferente de cero.');

            const updatedMaterial = {
                ...material,
                stock: Math.max(toNumber(material.stock) + delta, 0)
            };
            const movement = {
                id: makeId('inv'),
                materialId: material.id,
                date: getTodayKey(),
                movementType: delta > 0 ? 'entrada' : 'salida',
                quantity: delta,
                note
            };

            setState((current) => ({
                ...current,
                materials: (current.materials || []).map((item) => String(item.id) === String(id) ? updatedMaterial : item),
                inventoryMovements: [movement, ...(current.inventoryMovements || [])]
            }));

            const negocioId = activeBusinessIdRef.current;
            if (negocioId) {
                await guardarEnServidor([
                    { type: 'material', id: updatedMaterial.id },
                    { type: 'inventoryMovement', id: movement.id }
                ], 'Movimiento guardado en el teléfono. Se subirá cuando haya conexión.', async () => {
                    applyServerVersion(updatedMaterial, await saveRomaFinanceMaterial(negocioId, updatedMaterial));
                    applyServerVersion(movement, await saveRomaFinanceInventoryMovement(negocioId, movement));
                });
            }

            return movement;
        },

        async saveService(service) {
            const savedService = {
                ...service,
                id: service.id || makeId('srv'),
                name: String(service.name || '').trim() || 'Servicio',
                category: service.category || 'General',
                price: toNumber(service.price),
                duration: Math.max(toNumber(service.duration), 1),
                currency: service.currency || stateRef.current.config.mainCurrency || 'CUP',
                active: service.active !== false,
                defaultMaterials: service.defaultMaterials || []
            };

            setState((current) => {
                const services = current.services || [];
                const exists = services.some((item) => String(item.id) === String(savedService.id));
                return {
                    ...current,
                    services: exists
                        ? services.map((item) => String(item.id) === String(savedService.id) ? savedService : item)
                        : [savedService, ...services]
                };
            });

            const negocioId = activeBusinessIdRef.current;
            if (negocioId) {
                await guardarEnServidor([{ type: 'service', id: savedService.id }], 'Servicio guardado en el teléfono. Se subirá cuando haya conexión.', async () => {
                    applyServerVersion(savedService, await saveRomaFinanceService(negocioId, savedService));
                });
            }

            return savedService;
        },

        async deleteService(service) {
            const serviceId = typeof service === 'string' ? service : service?.id;
            if (!serviceId) return;

            setState((current) => ({
                ...current,
                services: (current.services || []).filter((item) => String(item.id) !== String(serviceId))
            }));

            const negocioId = activeBusinessIdRef.current;
            if (negocioId) {
                await guardarEnServidor([{ type: 'deleteService', id: serviceId }], 'Servicio eliminado en el teléfono. Se subirá cuando haya conexión.', 
                    () => deleteRomaFinanceService(negocioId, service));
            }
        },

        async updateConfig(config) {
            const nextConfig = {
                ...stateRef.current.config,
                ...config,
                rates: {
                    ...stateRef.current.config.rates,
                    ...(config.rates || {})
                },
                ratesUpdatedAt: config.ratesUpdatedAt || new Date().toISOString()
            };

            const configErrors = validateFinanceConfig(nextConfig);
            if (configErrors.length > 0) {
                throw new Error(configErrors[0]);
            }

            setState((current) => ({
                ...current,
                config: nextConfig
            }));

            const negocioId = activeBusinessIdRef.current;
            if (negocioId) {
                await guardarEnServidor([{ type: 'config', id: 'config' }], 'Configuración guardada en el teléfono. Se subirá cuando haya conexión.', async () => {
                    applyServerVersion(nextConfig, await saveRomaFinanceConfig(negocioId, nextConfig));
                });
            }
        },

        async setBusiness(business) {
            if (!business) return;

            activeBusinessIdRef.current = business.id;
            let localBusinessState = loadBusinessFinanceState(business);
            try {
                const indexedRecord = await loadFinanceStateFromIndexedDb(business.id);
                const localUpdatedAt = window.localStorage.getItem(`${getBusinessStorageKey(business.id)}_updated_at`) || '';
                if (indexedRecord?.state && String(indexedRecord.savedAt || '') >= String(localUpdatedAt)) {
                    localBusinessState = {
                        ...hydrateFinanceState(indexedRecord.state),
                        business: getBusinessInfoForState(business, indexedRecord.state.business)
                    };
                }
            } catch (error) {
                console.warn('No se pudo leer el respaldo IndexedDB:', error);
            }
            localBusinessState = { ...localBusinessState, hydrated: true };
            stateRef.current = localBusinessState;

            setState(() => ({
                ...localBusinessState,
                loadingFinanceData: true,
                syncError: '',
                business: getBusinessInfoForState(business, localBusinessState.business)
            }));

            const ponerAlDia = (async () => {
                try {
                    await pushPendingChanges();
                    const financeState = await loadRomaFinanceData(business);
                    if (activeBusinessIdRef.current !== business.id) return;
                    setState((current) => unirConServidor(current, financeState));
                    ponerTasasAlDia(financeState);
                } catch (error) {
                    console.error('No se pudieron cargar los datos financieros:', error);
                    setState((current) => ({
                        ...current,
                        loadingFinanceData: false,
                        isOnline: navigator.onLine !== false,
                        syncStatus: (current.pendingSync || []).length > 0 ? 'pending' : 'offline',
                        syncError: 'Trabajando con datos guardados en este telefono. Sincroniza cuando tengas internet.'
                    }));
                }
            })();

            // La primera vez no hay nada que ensenar y hay que esperar al servidor.
            if (!localBusinessState.lastSyncAt) await ponerAlDia;
        },

        async saveCostSheet(sheet) {
            const existingSheet = (stateRef.current.costSheets || []).find((item) => String(item.id) === String(sheet.id));
            const savedSheet = {
                ...(existingSheet || {}),
                ...sheet,
                id: sheet.id || makeId('sheet'),
                createdAt: sheet.createdAt || existingSheet?.createdAt || new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                effectiveFrom: sheet.effectiveFrom || existingSheet?.effectiveFrom || getTodayKey(),
                rateToMain: getRateToMainCurrency(sheet.saleCurrency || stateRef.current.config.mainCurrency, stateRef.current.config)
            };

            setState((current) => ({
                ...current,
                costSheets: (current.costSheets || []).some((item) => String(item.id) === String(savedSheet.id))
                    ? (current.costSheets || []).map((item) => String(item.id) === String(savedSheet.id) ? savedSheet : item)
                    : [savedSheet, ...(current.costSheets || [])]
            }));

            const negocioId = activeBusinessIdRef.current;
            if (negocioId) {
                await guardarEnServidor([{ type: 'costSheet', id: savedSheet.id }], 'Ficha guardada en el teléfono. Se subirá cuando haya conexión.', async () => {
                    applyServerVersion(savedSheet, await saveRomaFinanceCostSheet(negocioId, savedSheet));
                });
            }

            return savedSheet;
        },

        // Cuantos cobros ya guardados cambiarian si se aplicara esta ficha.
        // Solo cuenta; no toca nada. Sirve para poder preguntar antes.
        contarCobrosRecuperables(sheet, desde) {
            return planificarRecalculoDeCobros(stateRef.current, {
                sheet,
                desde,
                construirSnapshot: buildIncomeFinancialSnapshot
            }).length;
        },

        // Aplica la ficha a los cobros anteriores de ese servicio.
        //
        // OJO: aqui NO se llama a planIncomeInventory a proposito. addIncome si
        // lo hace, porque un cobro nuevo gasta material de verdad. Estos cobros
        // ya ocurrieron y su material ya se desconto (o nunca se registro):
        // volver a descontarlo dejaria el almacen en negativo. Aqui solo se
        // recalculan los numeros.
        // Guarda las tasas por fechas y rehace los cobros y gastos ya guardados
        // en esas fechas, que tenian congelada la tasa del dia en que se
        // apuntaron. Mismo cuidado que recalcularCobrosDeFicha: de uno en uno,
        // con un respiro, y el que falle se encola sin cortar a los demas.
        async aplicarTasasPorFecha(historial) {
            const current = stateRef.current.config;
            const anteriores = getTasasPorFecha(current);
            await actions.updateConfig({
                rates: { ...current.rates, historial },
                ratesUpdatedAt: current.ratesUpdatedAt
            });
            const config = stateRef.current.config;
            const { cobros, gastos } = planificarTasasPorFecha(stateRef.current, config, anteriores);

            const cobroPorId = new Map(cobros.map((e) => [String(e.id), e]));
            const gastoPorId = new Map(gastos.map((e) => [String(e.id), e]));
            setState((st) => ({
                ...st,
                incomeEntries: (st.incomeEntries || []).map((row) => cobroPorId.get(String(row.id)) || row),
                expenseEntries: (st.expenseEntries || []).map((row) => gastoPorId.get(String(row.id)) || row)
            }));

            const total = cobros.length + gastos.length;
            if (!activeBusinessIdRef.current) {
                cobros.forEach((e) => queueSync({ type: 'income', id: e.id }));
                gastos.forEach((e) => queueSync({ type: 'expense', id: e.id }));
                return { cobros: cobros.length, gastos: gastos.length, actualizados: 0, fallidos: total };
            }

            let actualizados = 0;
            let fallidos = 0;
            const trabajos = [
                ...cobros.map((e) => ({ e, tipo: 'income', guardar: saveRomaFinanceIncome })),
                ...gastos.map((e) => ({ e, tipo: 'expense', guardar: saveRomaFinanceExpense }))
            ];
            trabajos.forEach(({ e, tipo }) => queueSync({ type: tipo, id: e.id }));
            const negocioId = activeBusinessIdRef.current;
            for (const [indice, { e, tipo, guardar }] of trabajos.entries()) {
                if (indice > 0) await new Promise((listo) => setTimeout(listo, 120));
                const subio = await guardarEnServidor([{ type: tipo, id: e.id }], 'Tasas guardadas en el teléfono. Se subirán cuando haya conexión.', async () => {
                    applyServerVersion(e, await guardar(negocioId, e));
                });
                if (subio) actualizados += 1;
                else fallidos += 1;
            }

            return { cobros: cobros.length, gastos: gastos.length, actualizados, fallidos };
        },

        async recalcularCobrosDeFicha(sheet, desde) {
            const pendientes = planificarRecalculoDeCobros(stateRef.current, {
                sheet,
                desde,
                construirSnapshot: buildIncomeFinancialSnapshot
            });
            if (!pendientes.length) return { total: 0, actualizados: 0, fallidos: 0 };

            // La ficha pasa a estar vigente desde el cobro mas viejo que se
            // acaba de recalcular. Sin esto, los cobros quedarian apuntando a
            // una ficha que "empieza" despues que ellos: incoherente, y el
            // proximo recalculo volveria a ofrecer lo mismo.
            const vigenciaNueva = pendientes
                .map((entry) => String(entry.date || ''))
                .filter(Boolean)
                .sort()[0] || sheet?.effectiveFrom;
            // Se referencia "actions" y no "this": si alguien desestructura la
            // accion (const { recalcularCobrosDeFicha } = actions), this se
            // pierde y esto reventaria justo en el unico momento que importa.
            if (sheet && vigenciaNueva && String(vigenciaNueva) < String(sheet.effectiveFrom || '')) {
                await actions.saveCostSheet({ ...sheet, effectiveFrom: vigenciaNueva });
            }

            const porId = new Map(pendientes.map((entry) => [String(entry.id), entry]));
            const originales = new Map((stateRef.current.incomeEntries || [])
                .filter((row) => porId.has(String(row.id)))
                .map((row) => [String(row.id), row]));
            setState((current) => ({
                ...current,
                incomeEntries: (current.incomeEntries || []).map((row) => porId.get(String(row.id)) || row)
            }));

            if (!activeBusinessIdRef.current) {
                pendientes.forEach((entry) => queueSync({ type: 'income', id: entry.id }));
                return { total: pendientes.length, actualizados: 0, fallidos: pendientes.length };
            }

            // Todos de una vez y con el costo calculado en el servidor
            // (supabase/fase0-servidor.sql). Guardarlos uno a uno no servia: el
            // servidor conserva el costo de un cobro si no cambian servicio ni
            // fecha, y al recargar volvian a costo 0. Los que el servidor no
            // cambie (sin ficha vigente alli) vuelven a como estaban, para que
            // el telefono no ensene un costo que el servidor no tiene.
            let sinFuncion = false;
            let cambiados = 0;
            const subioJunto = await guardarEnServidor(
                pendientes.map((entry) => ({ type: 'income', id: entry.id })),
                'Cobros guardados en el teléfono. Se subirán cuando haya conexión.',
                async () => {
                    const filas = await aplicarFichaACobrosEnServidor(pendientes.map((entry) => entry.id));
                    if (filas === null) {
                        sinFuncion = true;
                        throw new Error('El servidor aún no tiene aplicar_ficha_a_cobros_roma_finanzas.');
                    }
                    const delServidor = new Map(filas.map((fila) => [String(fila.id), fila]));
                    cambiados = filas.length;
                    setState((current) => ({
                        ...current,
                        incomeEntries: (current.incomeEntries || []).map((row) => {
                            const fila = delServidor.get(String(row.id));
                            if (fila) {
                                return {
                                    ...row,
                                    unitCostMain: toNumber(fila.unit_cost_main),
                                    costSheetId: fila.cost_sheet_id || '',
                                    profitMain: toNumber(fila.profit_main),
                                    margin: toNumber(fila.margin),
                                    version: toNumber(fila.version) || row.version,
                                    updatedAt: fila.updated_at || row.updatedAt
                                };
                            }
                            return originales.get(String(row.id)) || row;
                        })
                    }));
                }
            );
            if (!sinFuncion) {
                return subioJunto
                    ? { total: pendientes.length, actualizados: cambiados, fallidos: 0, sinFicha: pendientes.length - cambiados }
                    : { total: pendientes.length, actualizados: 0, fallidos: pendientes.length };
            }

            // Servidor sin la funcion nueva: como antes, uno a uno.
            let actualizados = 0;
            let fallidos = 0;
            const negocioId = activeBusinessIdRef.current;
            for (const [indice, entry] of pendientes.entries()) {
                // Un respiro entre guardados. Probado en LAG Barberia el
                // 13-09-2026: 119 escrituras seguidas a toda velocidad se
                // bloquearon en bloque (ERR_BLOCKED_BY_CLIENT) y no se guardo
                // ni una; una sola peticion pasaba sin problema. Con 120 ms el
                // peor caso tarda unos 15 s y no parece un ataque.
                if (indice > 0) await new Promise((listo) => setTimeout(listo, 120));
                // Uno que falle no puede tumbar los demas: queda en la cola y se sigue.
                const subio = await guardarEnServidor([{ type: 'income', id: entry.id }], 'Cobros guardados en el teléfono. Se subirán cuando haya conexión.', async () => {
                    applyServerVersion(entry, await saveRomaFinanceIncome(negocioId, entry));
                });
                if (subio) actualizados += 1;
                else fallidos += 1;
            }

            return { total: pendientes.length, actualizados, fallidos };
        },

        async deleteCostSheet(id) {
            setState((current) => ({
                ...current,
                costSheets: (current.costSheets || []).filter((item) => String(item.id) !== String(id))
            }));

            const negocioId = activeBusinessIdRef.current;
            if (negocioId) {
                await guardarEnServidor([{ type: 'deleteCostSheet', id }], 'Ficha eliminada en el teléfono. Se subirá cuando haya conexión.', 
                    () => deleteRomaFinanceCostSheet(negocioId, id));
            }
        },

        async syncNow() {
            setState((current) => ({
                ...current,
                syncStatus: 'syncing',
                syncError: ''
            }));

            try {
                await pushPendingChanges();

                const business = stateRef.current.business;
                const freshState = business?.id ? await loadRomaFinanceData(business) : {};
                setState((current) => unirConServidor(current, freshState));
                if (business?.id) ponerTasasAlDia(freshState);
            } catch (error) {
                console.error('No se pudo sincronizar:', error);
                setState((current) => ({
                    ...current,
                    syncStatus: (current.pendingSync || []).length > 0 ? 'pending' : 'offline',
                    isOnline: navigator.onLine !== false,
                    syncError: error.message || 'No se pudo sincronizar. Intenta otra vez cuando haya internet.'
                }));
            }
        }
    }), [queueSync, pushPendingChanges, guardarEnServidor, ponerTasasAlDia]);

    // Despues de cada carga del servidor, las citas nuevas de la agenda
    // descuentan su material. Va en un efecto, y no justo al cargar, para leer
    // el estado ya unido con lo que habia en el telefono.
    React.useEffect(() => {
        const negocioId = activeBusinessIdRef.current;
        if (!state.lastSyncAt || !negocioId) return;
        const plan = planMaterialDeCitas(stateRef.current);
        if (!plan.nuevos.length) return;

        const cambiadoPorId = new Map(plan.cambiados.map((material) => [String(material.id), material]));
        const idsNuevos = new Set(plan.nuevos.map((movement) => String(movement.id)));
        setState((current) => ({
            ...current,
            materials: (current.materials || []).map((material) => cambiadoPorId.get(String(material.id)) || material),
            inventoryMovements: [
                ...plan.nuevos,
                ...(current.inventoryMovements || []).filter((movement) => !idsNuevos.has(String(movement.id)))
            ]
        }));
        guardarEnServidor([
            ...plan.cambiados.map((material) => ({ type: 'material', id: material.id })),
            ...plan.nuevos.map((movement) => ({ type: 'inventoryMovement', id: movement.id }))
        ], 'Material de las citas guardado en el teléfono. Se subirá cuando haya conexión.', async () => {
            for (const material of plan.cambiados) {
                applyServerVersion(material, await saveRomaFinanceMaterial(negocioId, material));
            }
            for (const movement of plan.nuevos) {
                applyServerVersion(movement, await saveRomaFinanceInventoryMovement(negocioId, movement));
            }
        });
    }, [state.lastSyncAt]);

    // Vuelve la conexion (o se vuelve a la app): se sube solo lo que quedo en el telefono.
    React.useEffect(() => {
        let subiendo = false;
        const subirPendientes = async () => {
            if (subiendo || document.hidden || navigator.onLine === false) return;
            if (!activeBusinessIdRef.current || !(stateRef.current.pendingSync || []).length) return;
            if (!getRomaSessionToken()) return;
            subiendo = true;
            try {
                await actions.syncNow();
            } finally {
                subiendo = false;
            }
        };
        window.addEventListener('online', subirPendientes);
        document.addEventListener('visibilitychange', subirPendientes);
        return () => {
            window.removeEventListener('online', subirPendientes);
            document.removeEventListener('visibilitychange', subirPendientes);
        };
    }, [actions]);

    const value = React.useMemo(() => ({ state, actions }), [state, actions]);

    return (
        <FinanceContext.Provider value={value}>
            {children}
        </FinanceContext.Provider>
    );
}

function useFinanceApp() {
    const context = React.useContext(FinanceContext);
    if (!context) {
        throw new Error('useFinanceApp debe usarse dentro de FinanceProvider');
    }
    return context;
}
