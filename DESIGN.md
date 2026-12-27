# DESIGN.md, BootLeague

Hereda el sistema aprobado en ensemblitz (papel, Archivo, IBM Plex Mono, Doto, un amarillo de bandera). Un cambio de dirección lo decide Jesús. Esto solo dice cómo se usa ese sistema en un reproductor, no en un panel de pronósticos.

## Lectura

Es la mesa del salón un domingo por la noche, en Madrid: el vídeo manda a la izquierda y la lista de canales acompaña a la derecha. Energía media, ritmo en dos columnas desiguales, movimiento corto al pulsar. Si se quita el nombre, se reconoce por la marca de cinco casillas (la del centro, amarilla y más alta) y por el marco del vídeo con sombra dura.

## Tokens

Los mismos que ensemblitz. Contraste ya medido allí.

| Token | Claro | Oscuro |
|---|---|---|
| `--paper` | `#F4F4F2` | `#0E0F11` |
| `--surface` | `#FFFFFF` | `#17181B` |
| `--ink` | `#101113` | `#F2F2EF` |
| `--ink-2` | `#50525A` | `#A6A8AF` |
| `--ink-3` | `#666870` | `#8E9098` |
| `--rule` | `#D5D5D0` | `#2A2B30` |
| `--flag` | `#FFD60A` | `#FFD60A` |
| `--on-flag` | `#101113` | `#101113` |

El amarillo es relleno: la casilla central de la marca y el fondo del enlace "saltar al vídeo" cuando recibe el foco. No es texto sobre papel. No hay verde ni rojo para el estado del motor: lo dice la frase.

Oscuro por defecto (`#0E0F11`, coherente con Android TV) aunque el sistema esté en claro. El botón "Pasar a claro" dentro de Ajustes fija el papel claro (`#F4F4F2`) y la elección se guarda en el dispositivo. En modo oscuro no se aplican sombras sólidas pesadas; en claro se conserva la sombra editorial dura de 6 px.

## Tipo

| Voz | Fuente | Dónde |
|---|---|---|
| Nombre, títulos, canales | Archivo variable, eje de anchura | Anchura natural (100%) y peso firme, sin cortes de palabra en títulos estrechos. |
| Motor, hora pequeña, calidad, avisos | IBM Plex Mono | Cifras y estados, no titulares. |
| Reloj de Madrid | Doto, 44 px | Solo la hora. Lleva `aria-label` con la misma hora. |

Sin versalitas y sin tracking ancho. El nombre usa `clamp` entre 28 y 44 px, no el titular de 164 px de la jornada de ensemblitz: aquí la imagen manda, no el rótulo.

## Composición

Contenedor de 1240 px. A partir de 960 px la página es una columna y el vídeo queda arriba, porque en el móvil se mira antes de elegir.

La cabecera se mantiene en una sola fila limpia en móvil y escritorio: la marca a la izquierda y Ajustes a la derecha. El estado del motor, el diagnóstico, el cambio de tema, vincular dispositivo, salir y la gestión de canales (editar/quitar, altas e importación m3u) viven dentro de Ajustes.

La división ancha favorece el escenario (aprox. 65/35): el reproductor ocupa el protagonista a la izquierda y la lista de canales forma un carril scrollable a la derecha. El marco del vídeo recorta su contenido (`overflow: hidden`) y la superposición hace scroll interno seguro para que los controles de 44 px no se desborden en 16:9. En modo claro el marco y los diálogos llevan sombra dura de 6 px; en oscuro se omite para no recargar el contraste. El interior del marco es negro porque ahí va la imagen.

Debajo del marco van la barra de estado real del motor, el botón de pantalla completa, el botón de parar y el selector de fuentes del canal cuando hay más de una.

Las filas de canal se separan con un filete punteado de 1 px y solo muestran la acción de reproducir, sin botones CRUD por fila. El canal en reproducción invierte tinta y papel para leerse desde el sofá.

Los grupos, chips y botones interactivos usan una escala coherente de 4 a 6 px de radio, mientras que los contenedores principales y el marco del vídeo mantienen 2 px. El activo invierte la tinta o destaca el borde. No se mezclan botones píldora muy redondeados junto a cajas cuadradas.

## Mando

Flechas: grupos, canales, ajustes, escenario. Derecha salta al vídeo. Izquierda vuelve a la lista. Inicio y fin van a la búsqueda y al escenario. `F` alterna pantalla completa fuera de los campos de texto. Dentro de un campo de texto las flechas mueven el cursor. Escape sale del campo, cierra Ajustes y anula un "Confirmar" a medias.

El foco visible es un contorno de 2 px, separado 3 px. En la fila invertida el contorno pasa a color papel para seguir viéndose. En Android TV, el foco D-pad usa un anillo de alto contraste y un ligero realce sólido de superficie para leerse desde el sofá. No se quita el contorno.

Dianas de 44 px en botones y campos.

## Movimiento

150 ms no hay: el pulsar desplaza el botón 1 px. Con `prefers-reduced-motion` ese desplazamiento se apaga. Nada en bucle. El reloj se actualiza cada 30 s, no parpadea.

## Qué se toma de las referencias

| Sitio | Se toma | No se toma |
|---|---|---|
| illos.dev | Un acento solo, el producto a la vista | Degradados decorativos |
| neaticons.com | Una rejilla para la marca de casillas | Un campo de iconos decorativos |
| autorouter.com | El control real (la clave, el identificador) en la primera pantalla | Estética de ventana de Mac |
| ogimagecn.com | Titular apretado, botón sólido junto a botón de contorno | Geist |
| mdxcn.dev | Filetes y densidad de texto | Rejilla de fondo |
| amicro.dev | El indicador de grupo que cambia de estado al pulsarlo | Fondo negro por sistema |
| easyui.site | La cifra grande del reloj junto a un control pequeño | Radios píldora incoherentes |
| evilbuttons.com | Una marca con voz propia en el nombre | Degradado y perspectiva |
| bencho.dev | Filtros con recuento | Hero centrado con dos llamadas |

## Estados

Vacío: no hay canales y el propio marco ofrece abrir Ajustes. Cargando: "Abriendo la mesa." Buscando pares: se muestran el estado, el progreso, los pares y la velocidad reales que devuelve el motor (sin inventar cifras). Error de clave, de lista o de señal: una frase en el sitio del fallo, con opción de reintentar o saltar a la siguiente fuente. El motor en línea enseña la versión que de verdad ha contestado.

## Qué no entra

Degradados decorativos ni brillos/glows de adorno (se permite solo un scrim oscuro suave tras el HUD sobre el vídeo para garantizar legibilidad), orbes, vidrio esmerilado en listas largas (se reserva `backdrop-filter` a cabecera, overlays y HUD; las listas largas de canales y agenda usan superficies sólidas), segundo acento, emojis, iconos de librería, insignias de "beta", flechas en los botones, secciones de tres pasos, testimonios, cifras de usuarios.
