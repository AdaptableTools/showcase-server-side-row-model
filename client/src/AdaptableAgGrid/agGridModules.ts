import { AgChartsEnterpriseModule } from 'ag-charts-enterprise';
import { Module, AllEnterpriseModule } from 'ag-grid-enterprise';

export const agGridModules: Module[] = [AllEnterpriseModule.with(AgChartsEnterpriseModule)];
