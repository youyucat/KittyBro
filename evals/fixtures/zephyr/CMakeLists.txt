find_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})
project(eval_zephyr)
target_sources(app PRIVATE src/main.c src/drivers/spi_dummy.c)
