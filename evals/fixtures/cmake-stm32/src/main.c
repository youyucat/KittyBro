#include "board.h"
#include "spi.h"

int main(void) {
  board_init();
  spi_transfer(0x55);
  for (;;) {
  }
}
