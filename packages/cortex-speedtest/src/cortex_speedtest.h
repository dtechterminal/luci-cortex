/* SPDX-License-Identifier: GPL-2.0-only */
/*
 * The userspace interface of cortex_speedtest: the device name and the
 * ioctl type and numbers. The ucode client (files/lib/cortex/speedtest.uc:
 * KDEV, KIOC, KNR) has the same values; tests/run.sh checks they match.
 */
#ifndef CORTEX_SPEEDTEST_H
#define CORTEX_SPEEDTEST_H

#define CST_DEV_NAME	"cortex-speedtest"	/* /dev/cortex-speedtest */
#define CST_IOC_TYPE	0xCE
#define CST_NR_STREAM	1
#define CST_NR_START	2
#define CST_NR_STOP	3
#define CST_NR_STATS	4

#endif
