// First Principles Core (MVP)
// Conserved species + energy + momentum with kinetic reactions and phase selection.

(function() {
    "use strict";

    var MOD_NAME = "mods/first_principles_core.js";
    var FP_PREFIX = "fp_";

    // Species tracked as molar-like fractions per pixel cell.
    var SPECIES = ["h2", "o2", "n2", "h2o", "sil", "fe", "u", "feo", "e"];

    var CONFLICTING_MODS = [
        "mods/velocity.js",
        "mods/velocity2.js",
        "mods/gravity.js",
        "mods/pressure_mvp.js",
        "mods/chem.js",
        "mods/chemLegacy.js",
        "mods/realistic_chemistry_overhaul.js"
    ];

    var LEGACY_TO_FP = {
        hydrogen: "fp_hydrogen",
        oxygen: "fp_oxygen",
        nitrogen: "fp_nitrogen",
        steam: "fp_steam",
        water: "fp_water",
        salt_water: "fp_water",
        dirty_water: "fp_water",
        pool_water: "fp_water",
        sugar_water: "fp_water",
        ice: "fp_ice",
        snow: "fp_ice",
        dirt: "fp_silicate",
        sand: "fp_silicate",
        rock: "fp_silicate",
        basalt: "fp_silicate",
        magma: "fp_molten_silicate",
        molten_dirt: "fp_molten_silicate",
        molten_rock: "fp_molten_silicate",
        iron: "fp_iron",
        steel: "fp_iron",
        rust: "fp_iron_oxide",
        molten_iron: "fp_molten_iron",
        uranium: "fp_uranium",
        molten_uranium: "fp_molten_uranium",
        plasma: "fp_plasma"
    };

    var FP_SEEDS = {
        fp_hydrogen: { h2: 1 },
        fp_oxygen: { o2: 1 },
        fp_nitrogen: { n2: 1 },
        fp_steam: { h2o: 1 },
        fp_water: { h2o: 1 },
        fp_ice: { h2o: 1 },
        fp_silicate: { sil: 1 },
        fp_molten_silicate: { sil: 1 },
        fp_iron: { fe: 1 },
        fp_molten_iron: { fe: 1 },
        fp_iron_oxide: { feo: 1 },
        fp_uranium: { u: 1 },
        fp_molten_uranium: { u: 1 },
        fp_plasma: { h2: 0.3, o2: 0.2, n2: 0.3, e: 0.2 }
    };

    var GAS_ELEMENTS = new Set(["fp_hydrogen", "fp_oxygen", "fp_nitrogen", "fp_steam"]);
    var LIQUID_ELEMENTS = new Set(["fp_water", "fp_molten_silicate", "fp_molten_iron", "fp_molten_uranium"]);
    var SOLID_ELEMENTS = new Set(["fp_ice", "fp_silicate", "fp_iron", "fp_iron_oxide", "fp_uranium"]);
    var PLASMA_ELEMENTS = new Set(["fp_plasma"]);

    var R_GAS = 8.314;
    var DEFAULT_MOLES = 1;

    var DIFFUSION_COEFF = {
        gas: 0.04,
        liquid: 0.008,
        solid: 0.0015,
        plasma: 0.06
    };

    var HEAT_CONDUCT = {
        gas: 0.018,
        liquid: 0.045,
        solid: 0.03,
        plasma: 0.07
    };

    var PHASE_TEMP_K = {
        water_melt: 273.15,
        water_boil: 373.15,
        silicate_melt: 1873.15,
        iron_melt: 1811.15,
        uranium_melt: 1405.15,
        plasma_ionize: 9000
    };

    function isFpElementName(name) {
        return typeof name === "string" && name.indexOf(FP_PREFIX) === 0;
    }

    function getPhaseFromElement(name) {
        if (PLASMA_ELEMENTS.has(name)) {
            return "plasma";
        }
        if (GAS_ELEMENTS.has(name)) {
            return "gas";
        }
        if (LIQUID_ELEMENTS.has(name)) {
            return "liquid";
        }
        if (SOLID_ELEMENTS.has(name)) {
            return "solid";
        }
        return "solid";
    }

    function createZeroSpecies() {
        var n = {};
        for (var i = 0; i < SPECIES.length; i++) {
            n[SPECIES[i]] = 0;
        }
        return n;
    }

    function ensureMinimumMass(n) {
        var total = totalMoles(n);
        if (total <= 0) {
            n.n2 = DEFAULT_MOLES;
        }
    }

    function totalMoles(n) {
        var t = 0;
        for (var i = 0; i < SPECIES.length; i++) {
            t += n[SPECIES[i]];
        }
        return t;
    }

    function clamp(v, lo, hi) {
        return v < lo ? lo : (v > hi ? hi : v);
    }

    function maxKey(n, keys) {
        var best = keys[0];
        var bestVal = n[best] || 0;
        for (var i = 1; i < keys.length; i++) {
            var k = keys[i];
            if ((n[k] || 0) > bestVal) {
                bestVal = n[k] || 0;
                best = k;
            }
        }
        return best;
    }

    function arrhenius(A, Ea, T) {
        if (!(T > 0)) {
            return 0;
        }
        var raw = A * Math.exp(-Ea / (R_GAS * T));
        return clamp(raw, 0, 0.25);
    }

    function ensureFpState(pixel) {
        if (!pixel || pixel.del || !isFpElementName(pixel.element)) {
            return;
        }

        if (!pixel.fp || !pixel.fp.n) {
            var seed = FP_SEEDS[pixel.element] || { n2: 1 };
            var n = createZeroSpecies();
            for (var key in seed) {
                n[key] = seed[key];
            }
            pixel.fp = {
                n: n,
                vx: 0,
                vy: 0,
                pressure: 0,
                density: 1
            };
        }

        if (typeof pixel.temp !== "number") {
            pixel.temp = 20;
        }

        ensureMinimumMass(pixel.fp.n);
    }

    function temperatureK(pixel) {
        return Math.max(80, pixel.temp + 273.15);
    }

    function findFpNeighbor(x, y) {
        if (outOfBounds(x, y) || isEmpty(x, y, true)) {
            return null;
        }
        var neighbor = pixelMap[x][y];
        if (!neighbor || neighbor.del || !isFpElementName(neighbor.element)) {
            return null;
        }
        ensureFpState(neighbor);
        return neighbor;
    }

    function pairwiseTransport(pixelA, pixelB) {
        var phaseA = getPhaseFromElement(pixelA.element);
        var phaseB = getPhaseFromElement(pixelB.element);
        var diff = (DIFFUSION_COEFF[phaseA] + DIFFUSION_COEFF[phaseB]) * 0.5;
        var cond = (HEAT_CONDUCT[phaseA] + HEAT_CONDUCT[phaseB]) * 0.5;

        var nA = pixelA.fp.n;
        var nB = pixelB.fp.n;

        for (var i = 0; i < SPECIES.length; i++) {
            var s = SPECIES[i];
            var a = nA[s];
            var b = nB[s];
            var flux = (a - b) * diff;
            var maxOutA = a * 0.45;
            var maxOutB = b * 0.45;
            flux = clamp(flux, -maxOutB, maxOutA);
            nA[s] -= flux;
            nB[s] += flux;
        }

        var dt = (pixelA.temp - pixelB.temp) * cond;
        pixelA.temp -= dt;
        pixelB.temp += dt;
    }

    function recomputePressureAndDensity(pixel) {
        var n = pixel.fp.n;
        var T = temperatureK(pixel);

        var gasMoles = n.h2 + n.o2 + n.n2 + n.h2o;
        var condensed = n.sil + n.fe + n.u + n.feo;
        var plasmaElectrons = n.e;
        var total = totalMoles(n);

        // Ideal-gas-like pressure term plus plasma contribution.
        var pressure = (gasMoles * T * 0.06) + (plasmaElectrons * T * 0.02);
        pixel.fp.pressure = clamp(pressure, 0, 12000);

        // Effective density (arbitrary units) based on composition.
        var weighted =
            gasMoles * 1.1 +
            plasmaElectrons * 0.25 +
            n.sil * 4.5 +
            n.fe * 7.5 +
            n.u * 13 +
            n.feo * 5.2;

        pixel.fp.density = weighted / Math.max(0.001, total);
    }

    function applyIonization(pixel) {
        var n = pixel.fp.n;
        var T = temperatureK(pixel);
        var gasMoles = n.h2 + n.o2 + n.n2 + n.h2o;

        var ionFrac = clamp((T - PHASE_TEMP_K.plasma_ionize) / PHASE_TEMP_K.plasma_ionize, 0, 0.95);
        var targetE = gasMoles * ionFrac;
        n.e += (targetE - n.e) * 0.2;
        if (n.e < 0) {
            n.e = 0;
        }
    }

    function applyKinetics(pixel) {
        var n = pixel.fp.n;
        var T = temperatureK(pixel);

        // 2 H2 + O2 -> 2 H2O
        var kForward = arrhenius(0.45, 36000, T);
        var limForward = Math.min(n.h2 * 0.5, n.o2);
        var xiForward = Math.min(limForward, limForward * kForward);
        if (xiForward > 0) {
            n.h2 -= 2 * xiForward;
            n.o2 -= xiForward;
            n.h2o += 2 * xiForward;
            pixel.temp += xiForward * 450;
        }

        // 2 H2O -> 2 H2 + O2 (high-temperature dissociation)
        var kReverse = T > 2500 ? arrhenius(0.18, 25000, T) : 0;
        var limReverse = n.h2o * 0.5;
        var xiReverse = Math.min(limReverse, limReverse * kReverse);
        if (xiReverse > 0) {
            n.h2o -= 2 * xiReverse;
            n.h2 += 2 * xiReverse;
            n.o2 += xiReverse;
            pixel.temp -= xiReverse * 280;
        }

        // 4 Fe + 3 O2 -> 2 Fe2O3 (lumped as feo)
        var kOx = arrhenius(0.12, 22000, T);
        var limOx = Math.min(n.fe * 0.25, n.o2 / 3);
        var xiOx = Math.min(limOx, limOx * kOx);
        if (xiOx > 0) {
            n.fe -= 4 * xiOx;
            n.o2 -= 3 * xiOx;
            n.feo += 2 * xiOx;
            pixel.temp += xiOx * 120;
        }

        ensureMinimumMass(n);
    }

    function chooseDisplayElement(pixel) {
        var n = pixel.fp.n;
        var T = temperatureK(pixel);

        var gasMoles = n.h2 + n.o2 + n.n2 + n.h2o;
        var plasmaFraction = n.e / Math.max(0.001, gasMoles + n.e);

        if (plasmaFraction > 0.33 && T >= PHASE_TEMP_K.plasma_ionize) {
            return "fp_plasma";
        }

        var condensed = n.sil + n.fe + n.u + n.feo;
        var total = totalMoles(n);
        var condensedFrac = condensed / Math.max(0.001, total);

        if (condensedFrac >= 0.55) {
            var domSolid = maxKey(n, ["sil", "fe", "u", "feo"]);
            if (domSolid === "sil") {
                return T >= PHASE_TEMP_K.silicate_melt ? "fp_molten_silicate" : "fp_silicate";
            }
            if (domSolid === "fe") {
                return T >= PHASE_TEMP_K.iron_melt ? "fp_molten_iron" : "fp_iron";
            }
            if (domSolid === "u") {
                return T >= PHASE_TEMP_K.uranium_melt ? "fp_molten_uranium" : "fp_uranium";
            }
            return "fp_iron_oxide";
        }

        var domGas = maxKey(n, ["h2", "o2", "n2", "h2o"]);
        if (domGas === "h2") {
            return "fp_hydrogen";
        }
        if (domGas === "o2") {
            return "fp_oxygen";
        }
        if (domGas === "n2") {
            return "fp_nitrogen";
        }

        if (T < PHASE_TEMP_K.water_melt) {
            return "fp_ice";
        }
        if (T < PHASE_TEMP_K.water_boil) {
            return "fp_water";
        }
        return "fp_steam";
    }

    function applyMomentumAndMove(pixel) {
        var left = findFpNeighbor(pixel.x - 1, pixel.y);
        var right = findFpNeighbor(pixel.x + 1, pixel.y);
        var up = findFpNeighbor(pixel.x, pixel.y - 1);
        var down = findFpNeighbor(pixel.x, pixel.y + 1);

        var pL = left ? left.fp.pressure : pixel.fp.pressure;
        var pR = right ? right.fp.pressure : pixel.fp.pressure;
        var pU = up ? up.fp.pressure : pixel.fp.pressure;
        var pD = down ? down.fp.pressure : pixel.fp.pressure;

        var density = clamp(pixel.fp.density, 0.2, 15);
        var ax = (pL - pR) * 0.00032 / density;
        var ay = (pU - pD) * 0.00032 / density;

        ay += 0.022 * density;
        ay -= 0.018 * (1 / density);

        pixel.fp.vx = (pixel.fp.vx + ax) * 0.84;
        pixel.fp.vy = (pixel.fp.vy + ay) * 0.84;

        if (Math.abs(pixel.fp.vx) < 0.03) {
            pixel.fp.vx = 0;
        }
        if (Math.abs(pixel.fp.vy) < 0.03) {
            pixel.fp.vy = 0;
        }

        var dx = pixel.fp.vx > 0.35 ? 1 : (pixel.fp.vx < -0.35 ? -1 : 0);
        var dy = pixel.fp.vy > 0.35 ? 1 : (pixel.fp.vy < -0.35 ? -1 : 0);

        if (dx !== 0 || dy !== 0) {
            if (!tryMove(pixel, pixel.x + dx, pixel.y + dy)) {
                pixel.fp.vx *= 0.45;
                pixel.fp.vy *= 0.45;
            }
            return;
        }

        // Thermal jitter for gases/plasma.
        var phase = getPhaseFromElement(pixel.element);
        if (phase === "gas" || phase === "plasma") {
            var options = [[0, -1], [-1, 0], [1, 0], [0, 1]];
            var pick = options[Math.floor(Math.random() * options.length)];
            tryMove(pixel, pixel.x + pick[0], pixel.y + pick[1]);
        }
    }

    function simulateFirstPrinciplesTick() {
        // Phase 1: initialize and refresh state.
        for (var i = 0; i < currentPixels.length; i++) {
            var p = currentPixels[i];
            if (!p || p.del || !isFpElementName(p.element)) {
                continue;
            }
            ensureFpState(p);
        }

        // Phase 2: pairwise transport (right/down only to avoid double-counting).
        for (var j = 0; j < currentPixels.length; j++) {
            var px = currentPixels[j];
            if (!px || px.del || !isFpElementName(px.element)) {
                continue;
            }

            var right = findFpNeighbor(px.x + 1, px.y);
            if (right) {
                pairwiseTransport(px, right);
            }

            var down = findFpNeighbor(px.x, px.y + 1);
            if (down) {
                pairwiseTransport(px, down);
            }
        }

        // Phase 3: local kinetics and ionization.
        for (var k = 0; k < currentPixels.length; k++) {
            var pixel = currentPixels[k];
            if (!pixel || pixel.del || !isFpElementName(pixel.element)) {
                continue;
            }
            applyKinetics(pixel);
            applyIonization(pixel);
            recomputePressureAndDensity(pixel);
            pixelTempCheck(pixel);
        }

        // Phase 4: momentum and movement + display-state mapping.
        for (var m = 0; m < currentPixels.length; m++) {
            var q = currentPixels[m];
            if (!q || q.del || !isFpElementName(q.element)) {
                continue;
            }

            applyMomentumAndMove(q);

            var targetElement = chooseDisplayElement(q);
            if (targetElement !== q.element && elements[targetElement]) {
                var keepState = q.fp;
                var keepTemp = q.temp;
                changePixel(q, targetElement, false);
                q.fp = keepState;
                q.temp = keepTemp;
            }
        }
    }

    function hideLegacyElements() {
        for (var name in elements) {
            if (isFpElementName(name)) {
                continue;
            }
            var info = elements[name];
            if (!info) {
                continue;
            }
            if (info.category === "tools" || info.category === "special") {
                continue;
            }
            info.hidden = true;
            info.excludeRandom = true;
            info.category = "legacy_hidden";
        }
    }

    function migrateLegacyPixels() {
        for (var i = 0; i < currentPixels.length; i++) {
            var pixel = currentPixels[i];
            if (!pixel || pixel.del) {
                continue;
            }
            if (isFpElementName(pixel.element)) {
                continue;
            }
            var mapped = LEGACY_TO_FP[pixel.element];
            if (!mapped || !elements[mapped]) {
                continue;
            }
            changePixel(pixel, mapped, false);
            ensureFpState(pixel);
        }
    }

    function removeConflictingMods() {
        var removed = [];
        for (var i = 0; i < CONFLICTING_MODS.length; i++) {
            var mod = CONFLICTING_MODS[i];
            var idx = enabledMods.indexOf(mod);
            if (idx !== -1) {
                enabledMods.splice(idx, 1);
                removed.push(mod);
            }
        }

        if (!removed.length) {
            return false;
        }

        localStorage.setItem("enabledMods", JSON.stringify(enabledMods));
        alert("first_principles_core removed conflicting mods:\n" + removed.join("\n") + "\nReloading now.");
        window.location.reload();
        return true;
    }

    function defineFpElements() {
        elements.fp_hydrogen = {
            color: ["#d8ecff", "#eef8ff"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp gases",
            state: "gas",
            density: 0.09,
            temp: 20
        };

        elements.fp_oxygen = {
            color: ["#c6ebff", "#dcf4ff"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp gases",
            state: "gas",
            density: 1.43,
            temp: 20
        };

        elements.fp_nitrogen = {
            color: ["#dde9ff", "#edf3ff"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp gases",
            state: "gas",
            density: 1.25,
            temp: 20
        };

        elements.fp_steam = {
            color: ["#eaf4ff", "#f7fbff"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp gases",
            state: "gas",
            density: 0.6,
            temp: 140
        };

        elements.fp_water = {
            color: ["#458dff", "#6eb0ff"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp liquids",
            state: "liquid",
            density: 997,
            temp: 20
        };

        elements.fp_ice = {
            color: ["#c4e4ff", "#d6eeff"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp solids",
            state: "solid",
            density: 917,
            temp: -20
        };

        elements.fp_silicate = {
            color: ["#8a7a6b", "#9d8d7f"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp solids",
            state: "solid",
            density: 2600,
            temp: 20
        };

        elements.fp_molten_silicate = {
            color: ["#ff9f54", "#ffc170"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp liquids",
            state: "liquid",
            density: 2400,
            temp: 1700
        };

        elements.fp_iron = {
            color: ["#9ba0a7", "#b1b6be"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp solids",
            state: "solid",
            density: 7870,
            temp: 20
        };

        elements.fp_molten_iron = {
            color: ["#ff9a4f", "#ffc06a"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp liquids",
            state: "liquid",
            density: 6980,
            temp: 1600
        };

        elements.fp_iron_oxide = {
            color: ["#985845", "#7e4738"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp solids",
            state: "solid",
            density: 5200,
            temp: 20
        };

        elements.fp_uranium = {
            color: ["#90a45f", "#7f9352"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp solids",
            state: "solid",
            density: 19050,
            temp: 20
        };

        elements.fp_molten_uranium = {
            color: ["#d3ce67", "#e3dd7f"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp liquids",
            state: "liquid",
            density: 17300,
            temp: 1300
        };

        elements.fp_plasma = {
            color: ["#ffe08f", "#ffd05f", "#fff0be"],
            behavior: behaviors.WALL,
            tick: function() {},
            category: "fp energy",
            state: "gas",
            density: 0.15,
            temp: 11000,
            conduct: 1
        };
    }

    defineFpElements();

    runAfterLoad(function() {
        if (removeConflictingMods()) {
            return;
        }

        hideLegacyElements();
        migrateLegacyPixels();

        console.log("[first_principles_core] active", {
            mod: MOD_NAME,
            trackedSpecies: SPECIES.length
        });
    });

    runEveryTick(function() {
        simulateFirstPrinciplesTick();
    });
})();
